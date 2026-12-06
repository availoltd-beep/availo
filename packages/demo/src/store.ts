import type { HoldSnapshot, PoolSnapshot, ReservationStore, ReservationTx, SiteSnapshot, TimeWindow, UserSnapshot, UserType } from "@availo/engine";

/**
 * The demo's data, held in the browser. Money is integer kobo as numbers (well
 * inside 2^53); times are ISO strings so the whole thing serialises as JSON.
 */
export type PoolKind = "campus" | "open" | "accessible";
export interface DemoZone { code: string; label: string; serves: PoolKind; bays: number; direction: string | null }

/** Location profiles as in migration 0007 (US-137). */
export const PROFILES: Record<string, { label: string; allowed: PoolKind[]; accepted: UserType[]; wallet: UserType[] }> = {
  open_field: { label: "Open-field private property", allowed: ["open", "accessible"], accepted: ["staff", "student", "guest"], wallet: [] },
  university: { label: "University", allowed: ["campus", "open", "accessible"], accepted: ["staff", "student", "guest"], wallet: ["staff", "student"] },
  hotel: { label: "Hotel partner", allowed: ["open", "accessible"], accepted: ["staff", "student", "guest"], wallet: [] },
};

export interface Db {
  v: 3;
  keys: { privateKey: string; keyId: number };
  locations: Array<{
    id: string; slug: string; name: string; property: string; propertyKind: string; profile: string; status: "draft" | "live" | "paused";
    area: string | null; address: string | null; building: string | null; gateDirections: string | null; entrancePhotoUrl: string | null;
    earlyEntryMinutes: number; holdMinutes: number; partnerShareBps: number | null;
    zones: DemoZone[]; hours: Array<{ weekday: number; opensMin: number; closesMin: number }>;
  }>;
  pools: Array<{ id: string; lotId: string; kind: PoolKind; capacity: number }>;
  tariffs: Array<{ id: string; lotId: string; rate: number; fee: number; minHours: number; maxHours: number; at: string }>;
  admins: Array<{ id: string; username: string; password: string; name: string; email?: string | null; role: "ops_admin" | "platform_admin"; status: "pending" | "active" | "off"; createdAt: string; lastLoginAt: string | null }>;
  audit: Array<{ lotId: string; at: string; actor: string; action: string; before: unknown; after: unknown }>;
  rules: Record<string, { walletEnabled: boolean; requiresId: boolean; label: string }>;
  users: Array<{ id: string; mobile: string; name: string; userType: "staff" | "student" | "guest"; campusId: string | null; email: string | null; state: "verified" }>;
  vehicles: Array<{ id: string; userId: string; plate: string }>;
  wallet: Array<{ id: string; userId: string; type: string; amount: number; allocated: number; reference: string; at: string; paymentId?: string }>;
  reservations: Array<{
    id: string; reference: string; userId: string; vehicleId: string; lotId: string; poolId: string; start: string; end: string; hours: number;
    tariffId: string; rate: number; fee: number; amount: number; walletEntryId: string | null; paymentId: string | null; holdId: string | null;
    idempotencyKey: string | null; status: "confirmed" | "cancelled"; at: string;
  }>;
  holds: Array<{
    id: string; reference: string; userId: string; vehicleId: string; lotId: string; poolId: string; start: string; end: string; hours: number;
    tariffId: string; rate: number; fee: number; amount: number; expiresAt: string; releasedAt: string | null;
    releaseReason: HoldSnapshot["releaseReason"]; idempotencyKey: string | null; at: string;
  }>;
  payments: Array<{
    id: string; reference: string; userId: string; purpose: "checkout" | "top_up"; amount: number; holdId: string | null;
    status: "initiated" | "succeeded" | "failed" | "abandoned"; fulfilment: "pending" | "fulfilled" | "refund_due" | "not_applicable";
    note: string | null; channel: string | null; paidAt: string | null; idempotencyKey: string | null; at: string;
  }>;
  /** What the stand-in payment provider knows: has the driver paid on its page? */
  provider: Record<string, { status: "abandoned" | "success" | "failed"; channel: string | null; amount: number; email: string; callbackUrl: string }>;
  passes: Array<{ id: string; reservationId: string; lotId: string; signedPart: string; pin: string; totpSecret: string; at: string }>;
  sessions: Array<{ id: string; reservationId: string; state: "active" | "ended"; enteredAt: string; exitedAt: string | null }>;
  gateEvents: Array<{ id: string; kind: string; method: string; passId: string | null; flags: string[]; occurredAt: string; recordedOffline: boolean; receivedAt: string }>;
  otps: Record<string, { code: string; expiresAt: string }>;
  tokens: Record<string, { userId: string; kind: "access" | "refresh" | "registration" | "attendant" | "admin"; mobile?: string; deviceId?: string; expiresAt: string }>;
  attendants: Array<{ id: string; username: string; password: string; name: string; lotId: string; active: boolean; lastLoginAt: string | null }>;
  devices: Array<{ id: string; label: string; code: string; token: string | null; lotId: string; revoked: boolean; at: string }>;
  sms: Array<{ id: number; to: string; body: string; at: string }>;
  lastPassShown: string | null;
  bp: Array<{ id: string; lotId: string; measuredAt: string; systolic: number; diastolic: number; pulse: number | null; userId: string | null; kept: boolean }>;
}

const HOUR = 3_600_000;
const overlaps = (s1: string, e1: string, w: TimeWindow) => Date.parse(s1) < w.end.getTime() && Date.parse(e1) > w.start.getTime();

/** The engine's persistence port over the in-browser data. Requests run one at a time, so the locks are no-ops. */
export function createStore(get: () => Db, set: (db: Db) => void, uuid: () => string): ReservationStore {
  return {
    async transaction(work) {
      const before = JSON.stringify(get());
      try {
        return await work(tx(get, uuid));
      } catch (err) {
        set(JSON.parse(before) as Db); // all or nothing, as in Postgres
        throw err;
      }
    },
  };
}

function tx(get: () => Db, uuid: () => string): ReservationTx {
  const pool = (p: Db["pools"][number]): PoolSnapshot => ({ id: p.id, lotId: p.lotId, kind: p.kind, capacity: p.capacity });
  const hold = (h: Db["holds"][number]): HoldSnapshot => ({
    id: h.id, reference: h.reference, userId: h.userId, vehicleId: h.vehicleId, lotId: h.lotId, poolId: h.poolId,
    window: { start: new Date(h.start), end: new Date(h.end) }, hours: h.hours, tariffId: h.tariffId,
    rateAppliedKobo: BigInt(h.rate), serviceFeeKobo: BigInt(h.fee), amountKobo: BigInt(h.amount),
    expiresAt: new Date(h.expiresAt), releasedAt: h.releasedAt ? new Date(h.releasedAt) : null, releaseReason: h.releaseReason,
  });
  return {
    async getUser(id) {
      const db = get();
      const u = db.users.find((x) => x.id === id);
      return u ? ({ id: u.id, userType: u.userType, verificationState: u.state, accessibleEligible: false } satisfies UserSnapshot) : null;
    },
    async getSite(lotId) { return siteOf(get(), lotId); },
    async vehicleBelongsTo(vehicleId, userId) { return get().vehicles.some((v) => v.id === vehicleId && v.userId === userId); },
    async tariffInForce(lotId) {
      const t = tariffOf(get(), lotId);
      return t ? { id: t.id, hourlyRateKobo: BigInt(t.rate), serviceFeeKobo: BigInt(t.fee), minHours: t.minHours, maxHours: t.maxHours } : null;
    },
    async listPools(lotId) { return get().pools.filter((p) => p.lotId === lotId).map(pool); },
    async lockPools(ids) { return get().pools.filter((p) => ids.includes(p.id)).map(pool); },
    async lockWallet() { /* requests are serialised */ },
    async claimsOverlapping(ids, window, now, excludeHoldId) {
      const db = get();
      return [
        ...db.reservations.filter((r) => ids.includes(r.poolId) && r.status === "confirmed" && overlaps(r.start, r.end, window)),
        ...db.holds.filter((h) => ids.includes(h.poolId) && !h.releasedAt && Date.parse(h.expiresAt) > now.getTime() && h.id !== excludeHoldId && overlaps(h.start, h.end, window)),
      ].map((c) => ({ poolId: c.poolId, window: { start: new Date(c.start), end: new Date(c.end) } }));
    },
    async walletBalanceKobo(userId) { return BigInt(get().wallet.filter((w) => w.userId === userId).reduce((n, w) => n + w.amount, 0)); },
    async walletBalances(userId) {
      const es = get().wallet.filter((w) => w.userId === userId);
      return { totalKobo: BigInt(es.reduce((n, w) => n + w.amount, 0)), allocatedKobo: BigInt(es.reduce((n, w) => n + w.allocated, 0)) };
    },
    async appendWalletDebit({ userId, amountKobo, allocatedKobo, reference }) {
      const id = uuid();
      get().wallet.push({ id, userId, type: "reservation_debit", amount: -Number(amountKobo), allocated: -Number(allocatedKobo), reference, at: new Date().toISOString() });
      return id;
    },
    async insertReservation(r) {
      const db = get();
      if (r.idempotencyKey && db.reservations.some((x) => x.userId === r.userId && x.idempotencyKey === r.idempotencyKey)) throw Object.assign(new Error("duplicate key"), { code: "23505" });
      if (r.holdId && db.reservations.some((x) => x.holdId === r.holdId)) throw Object.assign(new Error("duplicate hold"), { code: "23505" });
      const id = uuid();
      db.reservations.push({
        id, reference: r.reference, userId: r.userId, vehicleId: r.vehicleId, lotId: r.lotId, poolId: r.poolId,
        start: r.window.start.toISOString(), end: r.window.end.toISOString(), hours: r.hours, tariffId: r.tariffId,
        rate: Number(r.rateAppliedKobo), fee: Number(r.serviceFeeKobo), amount: Number(r.amountKobo),
        walletEntryId: r.walletEntryId ?? null, paymentId: r.paymentTransactionId ?? null, holdId: r.holdId ?? null,
        idempotencyKey: r.idempotencyKey ?? null, status: "confirmed", at: new Date().toISOString(),
      });
      return id;
    },
    async liveHoldFor(userId, now) {
      const h = get().holds.filter((x) => x.userId === userId && !x.releasedAt && Date.parse(x.expiresAt) > now.getTime()).at(-1);
      return h ? hold(h) : null;
    },
    async insertHold(h) {
      const id = uuid();
      get().holds.push({
        id, reference: h.reference, userId: h.userId, vehicleId: h.vehicleId, lotId: h.lotId, poolId: h.poolId,
        start: h.window.start.toISOString(), end: h.window.end.toISOString(), hours: h.hours, tariffId: h.tariffId,
        rate: Number(h.rateAppliedKobo), fee: Number(h.serviceFeeKobo), amount: Number(h.amountKobo),
        expiresAt: h.expiresAt.toISOString(), releasedAt: null, releaseReason: null, idempotencyKey: h.idempotencyKey ?? null, at: new Date().toISOString(),
      });
      return id;
    },
    async getHold(id) { const h = get().holds.find((x) => x.id === id); return h ? hold(h) : null; },
    async lockHold(id) { const h = get().holds.find((x) => x.id === id); return h ? hold(h) : null; },
    async releaseHold(id, reason, at) {
      const h = get().holds.find((x) => x.id === id);
      if (h && !h.releasedAt) { h.releasedAt = at.toISOString(); h.releaseReason = reason; }
    },
    async vehicleBookedDuring(vehicleId, window) {
      return get().reservations.some((r) => r.vehicleId === vehicleId && r.status === "confirmed" && overlaps(r.start, r.end, window));
    },
    async reservationForHold(id) { return get().reservations.find((r) => r.holdId === id)?.id ?? null; },
  };
}

export { HOUR };

/** The location's rules, as the Postgres store reads them (US-137, US-011). */
export function siteOf(db: Db, lotId: string): SiteSnapshot | null {
  const l = db.locations.find((x) => x.id === lotId);
  if (!l) return null;
  const pr = PROFILES[l.profile]!;
  return { lotId: l.id, status: l.status, profile: l.profile, acceptedUserTypes: pr.accepted, walletUserTypes: pr.wallet, hours: l.hours, utcOffsetMinutes: 60 };
}

/** The latest tariff version in force (US-013). */
export function tariffOf(db: Db, lotId: string) {
  return db.tariffs.filter((t) => t.lotId === lotId).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null;
}
