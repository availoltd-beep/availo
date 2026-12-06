import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import type pg from "pg";
import { bpBand } from "@availo/shared";
import { CLOCK, type Clock } from "../common/clock.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";
import type { GateContext } from "../gate/attendant.guard.js";

/** How long a reading waits in someone's driver app for them to keep it. */
export const OFFER_DAYS = 7;

export interface BpCheckInput {
  id: string; measuredAt: Date; systolic: number; diastolic: number; pulse: number | null;
  recordedOffline: boolean; offerTo: string | null;
}

/**
 * Free BP checks at the gate. The attendant never learns whether a number has an
 * Availo account, and never sees anyone's history; the person decides in their own app.
 */
@Injectable()
export class BpService {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool, @Inject(CLOCK) private readonly clock: Clock) {}

  /** Offers nobody accepted in time stop being linked to anyone. */
  private async lapse(): Promise<void> {
    await this.pool.query("UPDATE bp_check SET user_id = NULL, offer_expires_at = NULL WHERE kept_at IS NULL AND offer_expires_at < $1", [this.clock.now()]);
  }

  /** From the gate's offline queue: applied once per id, in any order, as often as resent. */
  async record(ctx: GateContext, checks: BpCheckInput[]): Promise<Array<{ id: string; outcome: "accepted" | "duplicate" }>> {
    const now = this.clock.now();
    const out: Array<{ id: string; outcome: "accepted" | "duplicate" }> = [];
    for (const c of checks) {
      let userId: string | null = null;
      if (c.offerTo) {
        const { rows: [u] } = await this.pool.query<{ id: string }>("SELECT id FROM app_user WHERE mobile_e164 = $1", [c.offerTo]);
        userId = u?.id ?? null;
      }
      const { rowCount } = await this.pool.query(
        `INSERT INTO bp_check (id, lot_id, device_id, attendant_id, measured_at, systolic, diastolic, pulse, band, recorded_offline, received_at, user_id, offer_expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (id) DO NOTHING`,
        [c.id, ctx.lotId, ctx.deviceId, ctx.attendantId, c.measuredAt, c.systolic, c.diastolic, c.pulse, bpBand(c.systolic, c.diastolic).band,
          c.recordedOffline, now, userId, userId ? new Date(Math.max(now.getTime(), c.measuredAt.getTime()) + OFFER_DAYS * 86_400_000) : null]);
      out.push({ id: c.id, outcome: rowCount ? "accepted" : "duplicate" });
    }
    return out;
  }

  async mine(userId: string) {
    await this.lapse();
    const { rows } = await this.pool.query<{ id: string; measuredAt: Date; systolic: number; diastolic: number; pulse: number | null; location: string; kept: boolean; offerExpiresAt: Date | null }>(
      `SELECT b.id, b.measured_at AS "measuredAt", b.systolic, b.diastolic, b.pulse, l.name AS location, b.kept_at IS NOT NULL AS kept,
              b.offer_expires_at AS "offerExpiresAt"
         FROM bp_check b JOIN lot l ON l.id = b.lot_id WHERE b.user_id = $1 ORDER BY b.measured_at DESC LIMIT 200`, [userId]);
    const view = (r: (typeof rows)[number]) => ({ ...r, ...bpBand(r.systolic, r.diastolic) });
    return { offered: rows.filter((r) => !r.kept).map(view), kept: rows.filter((r) => r.kept).map((r) => ({ ...view(r), offerExpiresAt: null })) };
  }

  async keep(userId: string, id: string) {
    await this.lapse();
    const { rowCount } = await this.pool.query("UPDATE bp_check SET kept_at = $3 WHERE id = $1 AND user_id = $2", [id, userId, this.clock.now()]);
    if (!rowCount) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "That reading is no longer waiting for you.");
    return this.mine(userId);
  }

  /** "Delete" removes it from the person: it stays only as an anonymous count. */
  async forget(userId: string, id: string) {
    const { rowCount } = await this.pool.query("UPDATE bp_check SET user_id = NULL, offer_expires_at = NULL, kept_at = NULL WHERE id = $1 AND user_id = $2", [id, userId]);
    if (!rowCount) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such reading.");
    return this.mine(userId);
  }

  /** Anonymous counts per location, for the console and partners: no names, numbers or single readings. */
  async summary(days: number) {
    const since = new Date(this.clock.now().getTime() - days * 86_400_000);
    const { rows } = await this.pool.query(
      `SELECT l.id, l.name, count(*)::int AS checks,
              count(*) FILTER (WHERE b.band = 'healthy')::int AS healthy,
              count(*) FILTER (WHERE b.band IN ('raised', 'above'))::int AS raised,
              count(*) FILTER (WHERE b.band = 'high')::int AS high,
              count(*) FILTER (WHERE b.band = 'very_high')::int AS "veryHigh",
              count(*) FILTER (WHERE b.kept_at IS NOT NULL)::int AS kept
         FROM bp_check b JOIN lot l ON l.id = b.lot_id WHERE b.measured_at >= $1
        GROUP BY l.id, l.name ORDER BY checks DESC`, [since]);
    return { days, locations: rows };
  }
}
