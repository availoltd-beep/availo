import { createHash, createHmac, randomInt } from "node:crypto";
import { HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import type pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { CLOCK, type Clock } from "../common/clock.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";
import { detectType, MAX_FILE_BYTES, MAX_FILES, MAX_TOTAL_BYTES, safeFilename } from "./files.js";

export const PROPERTY_TYPES = ["hotel", "office", "estate", "open_ground", "university", "event_venue", "other"] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];
export const ENQUIRY_STATUSES = ["new", "contacted", "closed"] as const;

/** Per sender: a handful an hour is plenty for a real owner. Overall: a backstop against floods. */
const PER_SOURCE_PER_HOUR = 5;
const ALL_PER_DAY = 300;

export interface EnquiryInput {
  name: string; organisation: string; role: string | null; mobileE164: string; email: string | null;
  propertyType: PropertyType; area: string; address: string | null; spaces: number | null;
  availability: string | null; message: string | null;
}
export interface UploadedFile { originalname: string; size: number; buffer: Buffer }
export interface Actor { id: string; label: string }

@Injectable()
export class EnquiriesService {
  private readonly log = new Logger("Enquiries");
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** A keyed hash, so the sender's address is never stored but repeat senders can be counted. */
  sourceHash(source: string): string {
    return createHmac("sha256", this.config.otpPepper).update(`enquiry:${source}`).digest("hex");
  }

  async submit(input: EnquiryInput, files: UploadedFile[], source: string): Promise<{ reference: string; attachments: number }> {
    if (files.length > MAX_FILES) throw new ApiError(HttpStatus.BAD_REQUEST, "TOO_MANY_FILES", `Attach up to ${MAX_FILES} files.`);
    let total = 0;
    const checked = files.map((f, i) => {
      if (f.size > MAX_FILE_BYTES) throw new ApiError(HttpStatus.PAYLOAD_TOO_LARGE, "FILE_TOO_LARGE", `${f.originalname || "A file"} is larger than 8 MB.`);
      total += f.size;
      const type = detectType(f.buffer);
      if (!type) throw new ApiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "FILE_TYPE_NOT_ALLOWED", `${f.originalname || "A file"} isn't a PDF, photo (JPG, PNG, WEBP, HEIC) or Word document.`);
      return { ...type, filename: safeFilename(f.originalname, type.ext, i), buffer: f.buffer, sha256: createHash("sha256").update(f.buffer).digest("hex") };
    });
    if (total > MAX_TOTAL_BYTES) throw new ApiError(HttpStatus.PAYLOAD_TOO_LARGE, "FILES_TOO_LARGE", "Attachments add up to more than 25 MB. Send fewer or smaller files.");

    const hash = this.sourceHash(source);
    const now = this.clock.now();
    const { rows: [counts] } = await this.pool.query<{ mine: number; all: number }>(
      `SELECT count(*) FILTER (WHERE source_hash = $1 AND created_at > $2)::int AS mine,
              count(*) FILTER (WHERE created_at > $3)::int AS all
         FROM partner_enquiry WHERE created_at > $3`,
      [hash, new Date(now.getTime() - 3600_000), new Date(now.getTime() - 86_400_000)]);
    if ((counts?.mine ?? 0) >= PER_SOURCE_PER_HOUR || (counts?.all ?? 0) >= ALL_PER_DAY) {
      throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, "TOO_MANY_ENQUIRIES", "We've received several enquiries from you already. Try again in an hour, or email hello@availosolutions.com.");
    }

    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      let reference = "";
      for (let attempt = 0; attempt < 5 && !reference; attempt++) {
        const candidate = `AV-P-${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;
        const { rowCount } = await c.query("SELECT 1 FROM partner_enquiry WHERE reference = $1", [candidate]);
        if (!rowCount) reference = candidate;
      }
      const { rows: [e] } = await c.query<{ id: string }>(
        `INSERT INTO partner_enquiry (reference, name, organisation, role, mobile_e164, email, property_type, area, address, spaces, availability, message, source_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [reference, input.name, input.organisation, input.role, input.mobileE164, input.email, input.propertyType, input.area,
          input.address, input.spaces, input.availability, input.message, hash, now]);
      for (const f of checked) {
        await c.query(
          "INSERT INTO partner_enquiry_attachment (enquiry_id, filename, content_type, size_bytes, sha256, data) VALUES ($1, $2, $3, $4, $5, $6)",
          [e!.id, f.filename, f.contentType, f.buffer.length, f.sha256, f.buffer]);
      }
      await c.query("COMMIT");
      this.log.log(`Partner enquiry ${reference} received with ${checked.length} attachment(s)`);
      return { reference, attachments: checked.length };
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  }

  async list() {
    const { rows } = await this.pool.query(
      `SELECT e.id, e.reference, e.name, e.organisation, e.property_type AS "propertyType", e.area, e.spaces, e.status,
              e.created_at AS "createdAt", count(a.id)::int AS attachments
         FROM partner_enquiry e LEFT JOIN partner_enquiry_attachment a ON a.enquiry_id = e.id
        GROUP BY e.id ORDER BY e.created_at DESC LIMIT 500`);
    return { enquiries: rows, newCount: rows.filter((r) => r.status === "new").length };
  }

  async get(id: string) {
    const { rows: [e] } = await this.pool.query(
      `SELECT e.id, e.reference, e.name, e.organisation, e.role, e.mobile_e164 AS mobile, e.email, e.property_type AS "propertyType",
              e.area, e.address, e.spaces, e.availability, e.message, e.status, e.created_at AS "createdAt",
              e.status_changed_at AS "statusChangedAt", s.display_name AS "statusChangedBy"
         FROM partner_enquiry e LEFT JOIN staff_account s ON s.id = e.status_changed_by WHERE e.id = $1`, [id]);
    if (!e) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such enquiry.");
    const { rows: attachments } = await this.pool.query(
      `SELECT id, filename, content_type AS "contentType", size_bytes AS "sizeBytes" FROM partner_enquiry_attachment
        WHERE enquiry_id = $1 ORDER BY created_at, id`, [id]);
    return { ...e, attachments };
  }

  async setStatus(actor: Actor, id: string, status: (typeof ENQUIRY_STATUSES)[number]) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const { rows: [before] } = await c.query<{ status: string; reference: string }>("SELECT status, reference FROM partner_enquiry WHERE id = $1 FOR UPDATE", [id]);
      if (!before) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such enquiry.");
      await c.query("UPDATE partner_enquiry SET status = $2, status_changed_at = $3, status_changed_by = $4 WHERE id = $1", [id, status, this.clock.now(), actor.id]);
      await c.query(
        "INSERT INTO audit_log (actor_id, actor_label, action, entity, entity_id, before, after) VALUES ($1, $2, 'enquiry.status', 'partner_enquiry', $3, $4, $5)",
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

  /** Every download of an owner's document is recorded: who, when, which file. */
  async attachment(actor: Actor, enquiryId: string, attachmentId: string) {
    const { rows: [a] } = await this.pool.query<{ filename: string; content_type: string; data: Buffer }>(
      "SELECT filename, content_type, data FROM partner_enquiry_attachment WHERE id = $1 AND enquiry_id = $2", [attachmentId, enquiryId]);
    if (!a) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such attachment.");
    await this.pool.query(
      "INSERT INTO audit_log (actor_id, actor_label, action, entity, entity_id, after) VALUES ($1, $2, 'enquiry.attachment_downloaded', 'partner_enquiry', $3, $4)",
      [actor.id, actor.label, enquiryId, JSON.stringify({ attachmentId, filename: a.filename })]);
    return a;
  }
}
