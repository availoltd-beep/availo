import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import type pg from "pg";
import { minimumCapacity, peakOccupancy, withinOpeningHours, type Claim, type PoolKind } from "@availo/engine";
import { loadSite } from "@availo/db";
import { CLOCK, type Clock } from "../common/clock.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";

/** Africa/Lagos is UTC+1 all year (WAT). */
const WAT_OFFSET_MIN = 60;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const watWeekday = (d: Date) => new Date(d.getTime() + WAT_OFFSET_MIN * 60_000).getUTCDay();

/** A pool or a client inside a transaction. */
type Queryable = Pick<pg.Pool, "query">;

export interface Actor { id: string | null; label: string }

export interface ZoneView { code: string; label: string; serves: PoolKind; bays: number; direction: string | null }
export interface HoursView { weekday: number; day: string; opens: string; closes: string }

/** What drivers, attendants and the console all see of a location. */
export interface LocationView {
  id: string; slug: string; name: string; property: string; propertyKind: string;
  profile: string; profileLabel: string; status: "draft" | "live" | "paused";
  area: string | null; address: string | null; building: string | null; gateDirections: string | null; entrancePhotoUrl: string | null;
  gps: { lat: number; lng: number } | null;
  earlyEntryMinutes: number; holdMinutes: number; partnerShareBps: number | null;
  acceptedUserTypes: string[]; walletUserTypes: string[]; allowedPools: PoolKind[];
  hours: HoursView[]; todayHours: string | null; openNow: boolean;
  zones: ZoneView[];
  pools: Array<{ kind: PoolKind; capacity: number; freeNow: number }>;
  tariff: { id: string; hourlyRateKobo: string; serviceFeeKobo: string; minHours: number; maxHours: number } | null;
}

interface LotRow {
  id: string; slug: string; name: string; property: string; property_kind: string; profile: string; profile_label: string;
  status: LocationView["status"]; area: string | null; address: string | null; building: string | null; gate_directions: string | null;
  entrance_photo_url: string | null; gps_lat: string | null; gps_lng: string | null; early_entry_minutes: number; hold_minutes: number;
  partner_share_bps: number | null; accepted: string[]; wallet: string[]; allowed: PoolKind[];
}

const LOT_SELECT = `
  SELECT l.id, l.slug, l.name, p.name AS property, p.kind::text AS property_kind, l.profile, lp.label AS profile_label, l.status,
         l.area, l.address, l.building, l.gate_directions, l.entrance_photo_url, l.gps_lat::text, l.gps_lng::text,
         l.early_entry_minutes, l.hold_minutes, l.partner_share_bps,
         lp.accepted_user_types::text[] AS accepted, lp.wallet_user_types::text[] AS wallet, lp.allowed_pools::text[] AS allowed
    FROM lot l JOIN property p ON p.id = l.property_id JOIN location_profile lp ON lp.code = l.profile`;

/**
 * Locations (US-137, US-138, US-139, US-011). One service behind the driver's
 * location picker, the gate's location block and the console's Locations module,
 * so all three read the same thing.
 */
@Injectable()
export class LocationsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ——— Reads ———

  /** Drivers see live and paused locations; drafts are the console's alone. */
  async list(opts: { includeDrafts?: boolean } = {}): Promise<LocationView[]> {
    const { rows } = await this.pool.query<LotRow>(
      `${LOT_SELECT} ${opts.includeDrafts ? "" : "WHERE l.status <> 'draft'"} ORDER BY l.status = 'paused', l.name`);
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async get(id: string, opts: { includeDrafts?: boolean } = {}): Promise<LocationView> {
    const { rows: [r] } = await this.pool.query<LotRow>(`${LOT_SELECT} WHERE l.id = $1`, [id]);
    if (!r || (r.status === "draft" && !opts.includeDrafts)) throw new ApiError(HttpStatus.NOT_FOUND, "LOCATION_NOT_FOUND", "That location does not exist.");
    return this.view(r);
  }

  private async view(r: LotRow): Promise<LocationView> {
    const now = this.clock.now();
    const [{ rows: hours }, { rows: zones }, { rows: pools }, { rows: [tariff] }] = await Promise.all([
      this.pool.query<{ weekday: number; opens_min: number; closes_min: number }>(
        "SELECT weekday, opens_min, closes_min FROM opening_hours WHERE lot_id = $1 ORDER BY weekday", [r.id]),
      this.pool.query<ZoneView & { serves: PoolKind }>(
        "SELECT code, label, serves::text AS serves, bays, direction FROM zone WHERE lot_id = $1 ORDER BY sort_order, code", [r.id]),
      this.pool.query<{ id: string; kind: PoolKind; capacity: number }>(
        "SELECT id, kind::text AS kind, capacity FROM capacity_pool WHERE lot_id = $1 ORDER BY array_position(ARRAY['campus','open','accessible']::pool_kind[], kind)", [r.id]),
      this.pool.query<{ id: string; hourly_rate_kobo: string; service_fee_kobo: string; min_hours: number; max_hours: number }>(
        `SELECT id, hourly_rate_kobo::text, service_fee_kobo::text, min_hours, max_hours FROM tariff
          WHERE lot_id = $1 AND user_type IS NULL AND effective_from <= $2 ORDER BY effective_from DESC LIMIT 1`, [r.id, now]),
    ]);
    const nextHour = { start: now, end: new Date(now.getTime() + 3_600_000) };
    const claims = await this.claims(pools.map((p) => p.id), nextHour.start, nextHour.end);
    const todayRow = hours.find((h) => h.weekday === watWeekday(now));
    const site = { hours: hours.map((h) => ({ weekday: h.weekday, opensMin: h.opens_min, closesMin: h.closes_min })), utcOffsetMinutes: WAT_OFFSET_MIN };
    return {
      id: r.id, slug: r.slug, name: r.name, property: r.property, propertyKind: r.property_kind,
      profile: r.profile, profileLabel: r.profile_label, status: r.status,
      area: r.area, address: r.address, building: r.building, gateDirections: r.gate_directions, entrancePhotoUrl: r.entrance_photo_url,
      gps: r.gps_lat && r.gps_lng ? { lat: Number(r.gps_lat), lng: Number(r.gps_lng) } : null,
      earlyEntryMinutes: r.early_entry_minutes, holdMinutes: r.hold_minutes, partnerShareBps: r.partner_share_bps,
      acceptedUserTypes: r.accepted, walletUserTypes: r.wallet, allowedPools: r.allowed,
      hours: hours.map((h) => ({ weekday: h.weekday, day: DAY_NAMES[h.weekday]!, opens: hhmm(h.opens_min), closes: hhmm(h.closes_min) })),
      todayHours: hours.length === 0 ? "Open 24 hours" : todayRow
        ? (todayRow.opens_min === 0 && todayRow.closes_min === 1440 ? "Open 24 hours" : `${hhmm(todayRow.opens_min)}–${hhmm(todayRow.closes_min)}`)
        : null,
      openNow: r.status === "live" && withinOpeningHours(site, { start: now, end: new Date(now.getTime() + 60_000) }),
      zones: zones.map((z) => ({ code: z.code, label: z.label, serves: z.serves, bays: z.bays, direction: z.direction })),
      pools: pools.map((p) => ({
        kind: p.kind, capacity: p.capacity,
        freeNow: Math.max(0, p.capacity - peakOccupancy(claims.filter((c) => c.poolId === p.id), nextHour)),
      })),
      tariff: tariff ? { id: tariff.id, hourlyRateKobo: tariff.hourly_rate_kobo, serviceFeeKobo: tariff.service_fee_kobo, minHours: tariff.min_hours, maxHours: tariff.max_hours } : null,
    };
  }

  /** Confirmed reservations and live holds in these pools overlapping [from, to). Same rule the engine counts by. */
  private async claims(poolIds: string[], from: Date, to: Date, c: Queryable = this.pool): Promise<Claim[]> {
    if (poolIds.length === 0) return [];
    const { rows } = await c.query<{ pool_id: string; s: Date; e: Date }>(
      `SELECT pool_id, lower(time_window) AS s, upper(time_window) AS e FROM reservation
        WHERE pool_id = ANY($1::uuid[]) AND status = 'confirmed' AND time_window && tstzrange($2, $3, '[)')
       UNION ALL
       SELECT pool_id, lower(time_window), upper(time_window) FROM inventory_hold
        WHERE pool_id = ANY($1::uuid[]) AND released_at IS NULL AND expires_at > $4 AND time_window && tstzrange($2, $3, '[)')`,
      [poolIds, from, to, this.clock.now()]);
    return rows.map((r) => ({ poolId: r.pool_id, window: { start: r.s, end: r.e } }));
  }

  /** What still stops this location going live (US-139). Empty means ready. */
  async readiness(id: string): Promise<string[]> {
    const v = await this.get(id, { includeDrafts: true });
    const missing: string[] = [];
    if (!v.pools.some((p) => p.kind !== "accessible" && p.capacity > 0)) missing.push("Set the number of bays in at least one general pool.");
    if (!v.tariff) missing.push("Set an hourly rate.");
    if (v.hours.length === 0) missing.push("Set opening hours.");
    if (v.zones.length === 0) missing.push("Add at least one zone so attendants can direct drivers.");
    const { rows: [d] } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM gate_device WHERE lot_id = $1 AND revoked_at IS NULL", [id]);
    if (!d!.n) missing.push("Enrol at least one gate device.");
    return missing;
  }

  // ——— Writes (console). Every one records an audit row in the same transaction. ———

  async create(actor: Actor, input: {
    propertyName: string; propertyKind: string; name: string; slug: string; profile: string;
    area?: string | null | undefined; address?: string | null | undefined; building?: string | null | undefined; gateDirections?: string | null | undefined;
  }): Promise<LocationView> {
    const id = await this.tx(async (c) => {
      const { rows: [profile] } = await c.query<{ allowed: PoolKind[] }>(
        "SELECT allowed_pools::text[] AS allowed FROM location_profile WHERE code = $1", [input.profile]);
      if (!profile) throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, "UNKNOWN_PROFILE", "Choose one of the location types offered.");
      const { rows: [existing] } = await c.query<{ id: string }>("SELECT id FROM property WHERE lower(name) = lower($1) LIMIT 1", [input.propertyName]);
      const propertyId = existing?.id ?? (await c.query<{ id: string }>(
        "INSERT INTO property (name, kind) VALUES ($1, $2) RETURNING id", [input.propertyName, input.propertyKind])).rows[0]!.id;
      let lot;
      try {
        ({ rows: [lot] } = await c.query<{ id: string }>(
          `INSERT INTO lot (property_id, name, slug, profile, status, area, address, building, gate_directions, total_bays, status_changed_at)
           VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, $8, 0, $9) RETURNING id`,
          [propertyId, input.name, input.slug, input.profile, input.area ?? null, input.address ?? null, input.building ?? null, input.gateDirections ?? null, this.clock.now()]));
      } catch (err) {
        if ((err as { code?: string }).code === "23505") throw new ApiError(HttpStatus.CONFLICT, "SLUG_TAKEN", "Another location already uses that short name.");
        throw err;
      }
      // Every pool the profile allows exists from the start, at zero, so capacity is set in one place.
      for (const kind of profile.allowed) await c.query("INSERT INTO capacity_pool (lot_id, kind, capacity) VALUES ($1, $2, 0)", [lot!.id, kind]);
      await this.audit(c, actor, "location.create", lot!.id, "lot", lot!.id, null, input);
      return lot!.id;
    });
    return this.get(id, { includeDrafts: true });
  }

  async update(actor: Actor, id: string, patch: Partial<{
    name: string; area: string | null; address: string | null; building: string | null; gateDirections: string | null;
    entrancePhotoUrl: string | null; gpsLat: number | null; gpsLng: number | null; earlyEntryMinutes: number; holdMinutes: number; partnerShareBps: number | null;
  }>): Promise<LocationView> {
    const cols: Record<string, string> = {
      name: "name", area: "area", address: "address", building: "building", gateDirections: "gate_directions", entrancePhotoUrl: "entrance_photo_url",
      gpsLat: "gps_lat", gpsLng: "gps_lng", earlyEntryMinutes: "early_entry_minutes", holdMinutes: "hold_minutes", partnerShareBps: "partner_share_bps",
    };
    const keys = Object.keys(patch).filter((k) => k in cols && patch[k as keyof typeof patch] !== undefined);
    if (keys.length === 0) return this.get(id, { includeDrafts: true });
    await this.tx(async (c) => {
      const before = await this.lockLot(c, id);
      const sets = keys.map((k, i) => `${cols[k]} = $${i + 2}`).join(", ");
      await c.query(`UPDATE lot SET ${sets} WHERE id = $1`, [id, ...keys.map((k) => patch[k as keyof typeof patch])]);
      await this.audit(c, actor, "location.update", id, "lot", id,
        Object.fromEntries(keys.map((k) => [k, before[cols[k]!]])), Object.fromEntries(keys.map((k) => [k, patch[k as keyof typeof patch]])));
    });
    return this.get(id, { includeDrafts: true });
  }

  /**
   * US-023 holds through a console edit: the pool row is locked exactly as a
   * booking locks it, every future commitment is counted under that lock, and a
   * capacity below their peak is refused. A booking racing this edit either
   * commits first and is counted, or waits and sees the new capacity.
   */
  async setCapacity(actor: Actor, id: string, kind: PoolKind, capacity: number): Promise<LocationView> {
    await this.tx(async (c) => {
      const lot = await this.lockLot(c, id);
      const { rows: [allowed] } = await c.query<{ ok: boolean }>(
        "SELECT $2::pool_kind = ANY(allowed_pools) AS ok FROM location_profile WHERE code = $1", [lot.profile, kind]);
      if (!allowed?.ok) throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, "POOL_NOT_ALLOWED", "This type of location does not have that kind of bay.");
      let { rows: [pool] } = await c.query<{ id: string; capacity: number }>(
        "SELECT id, capacity FROM capacity_pool WHERE lot_id = $1 AND kind = $2 FOR UPDATE", [id, kind]);
      if (!pool) {
        ({ rows: [pool] } = await c.query<{ id: string; capacity: number }>(
          "INSERT INTO capacity_pool (lot_id, kind, capacity) VALUES ($1, $2, 0) RETURNING id, capacity", [id, kind]));
      }
      const now = this.clock.now();
      const floor = minimumCapacity(await this.claims([pool!.id], now, new Date("9999-01-01T00:00:00Z"), c), now);
      if (capacity < floor) {
        throw new ApiError(HttpStatus.CONFLICT, "CAPACITY_BELOW_COMMITTED",
          `${floor} ${floor === 1 ? "booking is" : "bookings are"} already committed at once in this pool. Set at least ${floor} bays, or wait until they end.`,
          { minimum: floor });
      }
      await c.query("UPDATE capacity_pool SET capacity = $2 WHERE id = $1", [pool!.id, capacity]);
      await c.query("UPDATE lot SET total_bays = (SELECT COALESCE(sum(capacity),0) FROM capacity_pool WHERE lot_id = $1) WHERE id = $1", [id]);
      await this.audit(c, actor, "pool.capacity", id, "capacity_pool", pool!.id, { kind, capacity: pool!.capacity }, { kind, capacity });
    });
    return this.get(id, { includeDrafts: true });
  }

  async setZones(actor: Actor, id: string, zones: ZoneView[]): Promise<LocationView> {
    const codes = new Set(zones.map((z) => z.code.toUpperCase()));
    if (codes.size !== zones.length) throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, "DUPLICATE_ZONE", "Each zone needs its own code.");
    await this.tx(async (c) => {
      await this.lockLot(c, id);
      const { rows: before } = await c.query("SELECT code, label, serves, bays, direction FROM zone WHERE lot_id = $1 ORDER BY sort_order", [id]);
      await c.query("DELETE FROM zone WHERE lot_id = $1", [id]);
      for (const [i, z] of zones.entries()) {
        await c.query("INSERT INTO zone (lot_id, code, label, serves, bays, direction, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [id, z.code.toUpperCase(), z.label, z.serves, z.bays, z.direction, i]);
      }
      await this.audit(c, actor, "zones.set", id, "zone", null, before, zones);
    });
    return this.get(id, { includeDrafts: true });
  }

  async setHours(actor: Actor, id: string, hours: Array<{ weekday: number; opens: string; closes: string }>): Promise<LocationView> {
    // An empty list would read as "open at all times". To stop bookings, pause the location instead.
    if (hours.length === 0) throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, "NO_OPEN_DAYS", "Open at least one day. To stop bookings, pause the location instead.");
    const days = new Set(hours.map((h) => h.weekday));
    if (days.size !== hours.length) throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, "DUPLICATE_DAY", "Give each day once.");
    for (const h of hours) {
      if (toMin(h.closes) <= toMin(h.opens)) throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_HOURS", `${DAY_NAMES[h.weekday]} closes before it opens.`);
    }
    await this.tx(async (c) => {
      await this.lockLot(c, id);
      const { rows: before } = await c.query("SELECT weekday, opens_min, closes_min FROM opening_hours WHERE lot_id = $1 ORDER BY weekday", [id]);
      await c.query("DELETE FROM opening_hours WHERE lot_id = $1", [id]);
      for (const h of hours) {
        await c.query("INSERT INTO opening_hours (lot_id, weekday, opens_min, closes_min) VALUES ($1, $2, $3, $4)", [id, h.weekday, toMin(h.opens), toMin(h.closes)]);
      }
      // Bookings already made keep their times: hours govern new bookings only.
      await this.audit(c, actor, "hours.set", id, "opening_hours", null, before, hours);
    });
    return this.get(id, { includeDrafts: true });
  }

  /** US-013: a rate change is a new tariff version; bookings keep the rate stored on them. */
  async newTariff(actor: Actor, id: string, t: { hourlyRateKobo: bigint; serviceFeeKobo: bigint; minHours: number; maxHours: number }): Promise<LocationView> {
    await this.tx(async (c) => {
      await this.lockLot(c, id);
      const { rows: [r] } = await c.query<{ id: string }>(
        `INSERT INTO tariff (lot_id, hourly_rate_kobo, service_fee_kobo, min_hours, max_hours, effective_from, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [id, t.hourlyRateKobo.toString(), t.serviceFeeKobo.toString(), t.minHours, t.maxHours, this.clock.now(), actor.label]);
      await this.audit(c, actor, "tariff.create", id, "tariff", r!.id, null,
        { hourlyRateKobo: t.hourlyRateKobo.toString(), serviceFeeKobo: t.serviceFeeKobo.toString(), minHours: t.minHours, maxHours: t.maxHours });
    });
    return this.get(id, { includeDrafts: true });
  }

  /** Go live (only when ready), pause, resume. Pausing never stops the gate: existing passes still verify. */
  async setStatus(actor: Actor, id: string, status: "live" | "paused"): Promise<LocationView> {
    if (status === "live") {
      const missing = await this.readiness(id);
      if (missing.length) throw new ApiError(HttpStatus.CONFLICT, "NOT_READY", "This location is not ready to go live.", { missing });
    }
    await this.tx(async (c) => {
      const before = await this.lockLot(c, id);
      if (before.status === status) return;
      await c.query("UPDATE lot SET status = $2, status_changed_at = $3 WHERE id = $1", [id, status, this.clock.now()]);
      await this.audit(c, actor, `location.${status === "live" ? (before.status === "paused" ? "resume" : "go_live") : "pause"}`, id, "lot", id,
        { status: before.status }, { status });
    });
    return this.get(id, { includeDrafts: true });
  }

  async auditTrail(id: string): Promise<Array<{ at: string; actor: string; action: string; before: unknown; after: unknown }>> {
    const { rows } = await this.pool.query<{ created_at: Date; actor_label: string; action: string; before: unknown; after: unknown }>(
      "SELECT created_at, actor_label, action, before, after FROM audit_log WHERE lot_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100", [id]);
    return rows.map((r) => ({ at: r.created_at.toISOString(), actor: r.actor_label, action: r.action, before: r.before, after: r.after }));
  }

  async audit(c: Queryable, actor: Actor, action: string, lotId: string | null, entity: string, entityId: string | null, before: unknown, after: unknown): Promise<void> {
    await c.query(
      "INSERT INTO audit_log (actor_id, actor_label, action, lot_id, entity, entity_id, before, after) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [actor.id, actor.label, action, lotId, entity, entityId, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after)]);
  }

  /** The gate's view of its own location, carried in every cache (US-138). */
  async forGate(id: string) {
    const v = await this.get(id, { includeDrafts: true });
    return { id: v.id, name: v.name, profile: v.profile, profileLabel: v.profileLabel, status: v.status, area: v.area, todayHours: v.todayHours, zones: v.zones };
  }

  /** The engine's own view of the site, for callers that need the same rules it applies. */
  site(id: string) {
    return loadSite(this.pool, id);
  }

  /**
   * NO KEY UPDATE, not UPDATE: a booking inserting a reservation takes a KEY SHARE
   * lock on its lot through the foreign key while holding its pool lock. A full
   * UPDATE lock here would wait on that booking while it waits on us.
   */
  private async lockLot(c: pg.ClientBase, id: string): Promise<Record<string, unknown> & { profile: string; status: string }> {
    const { rows: [l] } = await c.query<Record<string, unknown> & { profile: string; status: string }>("SELECT * FROM lot WHERE id = $1 FOR NO KEY UPDATE", [id]);
    if (!l) throw new ApiError(HttpStatus.NOT_FOUND, "LOCATION_NOT_FOUND", "That location does not exist.");
    return l;
  }

  private async tx<T>(work: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const r = await work(c);
      await c.query("COMMIT");
      return r;
    } catch (err) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }
}
