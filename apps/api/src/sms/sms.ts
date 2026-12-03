import { Logger } from "@nestjs/common";
import type pg from "pg";

/**
 * The SMS provider sits behind this interface from day one (handover §7 item 6).
 * Delivery status is part of the contract because US-059 depends on it.
 */
export interface SmsMessage { to: string; body: string; purpose: "otp" | "pass" | "warning" | "notice" }
export interface SmsResult { providerRef: string; status: "queued" | "sent" | "delivered" | "failed" }
export interface SmsSender { send(msg: SmsMessage): Promise<SmsResult> }

export const SMS_SENDER = Symbol("SMS_SENDER");

/** Development and test only. Keeps an outbox in memory; refused in production by loadConfig. */
export class DevSmsSender implements SmsSender {
  readonly provider = "dev";
  readonly outbox: Array<SmsMessage & { at: Date }> = [];
  constructor(private readonly log = false) {}
  async send(msg: SmsMessage): Promise<SmsResult> {
    this.outbox.push({ ...msg, at: new Date() });
    if (this.log) console.log(`[dev-sms] to ${msg.to}: ${msg.body}`);
    return { providerRef: `dev-${crypto.randomUUID()}`, status: "delivered" };
  }
  lastTo(to: string): SmsMessage | undefined {
    return [...this.outbox].reverse().find((m) => m.to === to);
  }
}

/**
 * Records every send in `notification_delivery` (US-059, NFR-AVL-05): who, why, which
 * provider reference and the status, never the text. A provider failure is recorded and
 * then re-thrown so callers keep their own failure handling; a failure to record is logged
 * and never undoes a message that has gone out.
 */
export class RecordingSmsSender implements SmsSender {
  private readonly log = new Logger("Sms");
  constructor(private readonly inner: SmsSender & { provider?: string }, private readonly pool: pg.Pool) {}

  async send(msg: SmsMessage): Promise<SmsResult> {
    const provider = this.inner.provider ?? "unknown";
    let result: SmsResult;
    try {
      result = await this.inner.send(msg);
    } catch (err) {
      await this.record(msg, provider, null, "failed", (err as Error).message.slice(0, 300));
      throw err;
    }
    await this.record(msg, provider, result.providerRef, result.status === "delivered" ? "delivered" : result.status === "failed" ? "failed" : "sent", null);
    return result;
  }

  private async record(msg: SmsMessage, provider: string, ref: string | null, status: string, detail: string | null) {
    try {
      await this.pool.query(
        `INSERT INTO notification_delivery (channel, purpose, recipient, provider, provider_ref, status, status_detail)
         VALUES ('sms', $1, $2, $3, $4, $5, $6)`,
        [msg.purpose, msg.to, provider, ref, status, detail]);
    } catch (err) {
      this.log.error(`Could not record SMS delivery (${provider} ${ref ?? "-"}): ${(err as Error).message}`);
    }
  }
}
