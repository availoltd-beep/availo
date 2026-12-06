import { createHmac, randomInt } from "node:crypto";
import { HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import type pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { CLOCK, type Clock } from "../common/clock.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";

export const COURSES = ["cpr_aed", "road_crash", "everyday", "parents", "bp_day"] as const;
export const ORGANISATION_TYPES = ["government", "company", "school", "transport", "health", "community", "other"] as const;
export const TRAINING_STATUSES = ["new", "contacted", "closed"] as const;

const PER_SOURCE_PER_HOUR = 5;
const ALL_PER_DAY = 300;

export interface TrainingInput {
  audience: "individual" | "group"; name: string; organisation: string | null;
  organisationType: (typeof ORGANISATION_TYPES)[number] | null; mobileE164: string; email: string | null;
  people: number; courses: Array<(typeof COURSES)[number]>; location: string | null; preferredMonth: string | null; message: string | null;
}
export interface Actor { id: string; label: string }

/** Health Safety training requests: a place on a public course, or training for a whole organisation. */
@Injectable()
export class TrainingService {
  private readonly log = new Logger("Training");
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private sourceHash(source: string): string {
    return createHmac("sha256", this.config.otpPepper).update(`training:${source}`).digest("hex");
  }

  async submit(input: TrainingInput, source: string): Promise<{ reference: string }> {
    const hash = this.sourceHash(source);
    const now = this.clock.now();
    const { rows: [counts] } = await this.pool.query<{ mine: number; all: number }>(
      `SELECT count(*) FILTER (WHERE source_hash = $1 AND created_at > $2)::int AS mine, count(*)::int AS all
         FROM training_enquiry WHERE created_at > $3`,
      [hash, new Date(now.getTime() - 3600_000), new Date(now.getTime() - 86_400_000)]);
    if ((counts?.mine ?? 0) >= PER_SOURCE_PER_HOUR || (counts?.all ?? 0) >= ALL_PER_DAY) {
      throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, "TOO_MANY_ENQUIRIES", "We've received several requests from you already. Try again in an hour, or email hello@availosolutions.com.");
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const reference = `AV-T-${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;
      const { rowCount } = await this.pool.query(
        `INSERT INTO training_enquiry (reference, audience, name, organisation, organisation_type, mobile_e164, email, people, courses,
                                       location, preferred_month, message, source_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT (reference) DO NOTHING`,
        [reference, input.audience, input.name, input.organisation, input.organisationType, input.mobileE164, input.email, input.people,
          input.courses, input.location, input.preferredMonth, input.message, hash, now]);
      if (rowCount) { this.log.log(`Training request ${reference} received (${input.audience}, ${input.people})`); return { reference }; }
    }
    throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, "TRY_AGAIN", "Something went wrong. Send the form again.");
  }

  async list() {
    const { rows } = await this.pool.query(
      `SELECT id, reference, audience, name, organisation, organisation_type AS "organisationType", people, courses, status,
              created_at AS "createdAt"
         FROM training_enquiry ORDER BY created_at DESC LIMIT 500`);
    return { requests: rows, newCount: rows.filter((r) => r.status === "new").length };
  }

  async get(id: string) {
    const { rows: [e] } = await this.pool.query(
      `SELECT e.id, e.reference, e.audience, e.name, e.organisation, e.organisation_type AS "organisationType", e.mobile_e164 AS mobile,
              e.email, e.people, e.courses, e.location, e.preferred_month AS "preferredMonth", e.message, e.status,
              e.created_at AS "createdAt", e.status_changed_at AS "statusChangedAt", s.display_name AS "statusChangedBy"
         FROM training_enquiry e LEFT JOIN staff_account s ON s.id = e.status_changed_by WHERE e.id = $1`, [id]);
    if (!e) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such request.");
    return e;
  }

  async setStatus(actor: Actor, id: string, status: (typeof TRAINING_STATUSES)[number]) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const { rows: [before] } = await c.query<{ status: string; reference: string }>("SELECT status, reference FROM training_enquiry WHERE id = $1 FOR UPDATE", [id]);
      if (!before) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such request.");
      await c.query("UPDATE training_enquiry SET status = $2, status_changed_at = $3, status_changed_by = $4 WHERE id = $1", [id, status, this.clock.now(), actor.id]);
      await c.query(
        "INSERT INTO audit_log (actor_id, actor_label, action, entity, entity_id, before, after) VALUES ($1, $2, 'training.status', 'training_enquiry', $3, $4, $5)",
        [actor.id, actor.label, id, JSON.stringify({ status: before.status }), JSON.stringify({ status, reference: before.reference })]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
    return this.get(id);
  }
}
