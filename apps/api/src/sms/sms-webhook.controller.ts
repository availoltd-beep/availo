import { Controller, HttpCode, HttpStatus, Inject, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import type pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";
import { parseTermiiReport, verifyTermiiSignature } from "./termii.js";

/**
 * Termii delivery reports (US-059). Authenticated by signature, not by token. Idempotent:
 * a repeated or late report never moves a message out of a final status, and an interim
 * "Message Sent" never overwrites "Delivered".
 */
@Controller("webhooks")
export class SmsWebhooksController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
  ) {}

  @Post("termii")
  @HttpCode(HttpStatus.OK)
  async termii(@Req() req: Request & { rawBody?: Buffer }) {
    const termii = this.config.sms.termii;
    const raw = req.rawBody;
    // NFR-SEC-09: nothing is read from a body whose signature does not verify. Without a
    // configured secret key there is nothing to verify against, so every report is refused.
    if (!termii?.secretKey || !raw || !verifyTermiiSignature(raw, req.headers["x-termii-signature"], termii.secretKey)) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, "BAD_SIGNATURE", "Webhook signature did not verify.");
    }
    let report;
    try {
      report = parseTermiiReport(raw);
    } catch {
      throw new ApiError(HttpStatus.BAD_REQUEST, "BAD_BODY", "Webhook body is not valid JSON.");
    }
    if (!report) return { received: true, matched: false };
    const { rowCount } = await this.pool.query(
      `UPDATE notification_delivery
          SET status = $2, status_detail = $3, status_at = now()
        WHERE provider = 'termii' AND provider_ref = $1
          AND status = 'sent' AND $2 <> 'sent'`,
      [report.ref, report.status, report.detail]);
    return { received: true, matched: (rowCount ?? 0) > 0 };
  }
}
