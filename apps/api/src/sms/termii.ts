import { createHmac, timingSafeEqual } from "node:crypto";
import type { SmsMessage, SmsResult, SmsSender } from "./sms.js";

/**
 * Termii (https://developers.termii.com/messaging-api).
 *
 * - Send: POST {baseUrl}/api/sms/send with api_key, to (international digits, no "+"),
 *   from (sender ID, 3–11 characters), sms, type "plain" and channel. Each Termii account
 *   has its own base URL, shown on its dashboard.
 * - Channel "dnd" is the transactional route: it reaches numbers on Do-Not-Disturb, which
 *   OTPs and expiry warnings must (US-001, US-059). "generic" does not.
 * - Delivery reports arrive by webhook with X-Termii-Signature, an HMAC-SHA512 of the raw
 *   body keyed with the account's secret key. Termii does not document the encoding, so
 *   hex and base64 are both accepted.
 */
export interface TermiiOptions {
  apiKey: string;
  senderId: string;
  baseUrl: string;
  channel: "dnd" | "generic";
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class TermiiSmsSender implements SmsSender {
  readonly provider = "termii";
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: TermiiOptions) {
    this.fetch = opts.fetch ?? fetch;
  }

  async send(msg: SmsMessage): Promise<SmsResult> {
    const res = await this.fetch(`${this.opts.baseUrl.replace(/\/+$/, "")}/api/sms/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        api_key: this.opts.apiKey,
        to: msg.to.replace(/^\+/, ""),
        from: this.opts.senderId,
        sms: msg.body,
        type: "plain",
        channel: this.opts.channel,
      }),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* reported below */ }
    if (!res.ok) {
      // The response never echoes the message, so it is safe to report; the request is not.
      throw new Error(`Termii refused the message (HTTP ${res.status}): ${String(body.message ?? text).slice(0, 200)}`);
    }
    const ref = body.message_id_str ?? body.message_id;
    if (ref === undefined || ref === null || ref === "") {
      throw new Error(`Termii accepted the request but returned no message_id: ${String(body.message ?? "").slice(0, 200)}`);
    }
    return { providerRef: String(ref), status: "sent" };
  }
}

export type DeliveryStatus = "sent" | "delivered" | "failed" | "rejected" | "expired";

/** Termii's report statuses (https://developer.termii.com/events-and-reports) mapped to ours. */
export function termiiStatus(status: string): DeliveryStatus | null {
  switch (status.trim().toLowerCase()) {
    case "message sent": return "sent";
    case "delivered": return "delivered";
    case "message failed": return "failed";
    case "dnd active on phone number":
    case "rejected": return "rejected";
    case "expired": return "expired";
    default: return null; // "Received" is an inbound message, not a report on ours
  }
}

export function verifyTermiiSignature(rawBody: Buffer, header: string | string[] | undefined, secretKey: string): boolean {
  const sig = (Array.isArray(header) ? header[0] : header)?.trim();
  if (!sig || !secretKey) return false;
  const expected = createHmac("sha512", secretKey).update(rawBody).digest();
  const candidates: Buffer[] = [];
  if (/^[0-9a-fA-F]{128}$/.test(sig)) candidates.push(Buffer.from(sig, "hex"));
  else candidates.push(Buffer.from(sig, "base64"));
  return candidates.some((c) => c.length === expected.length && timingSafeEqual(c, expected));
}

export interface TermiiReport { ref: string; status: DeliveryStatus; detail: string }

/** Pulls the fields reconciliation needs from a report; the message text in it is ignored. */
export function parseTermiiReport(rawBody: Buffer): TermiiReport | null {
  const body = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
  const ref = body.message_id ?? body.id;
  const raw = typeof body.status === "string" ? body.status : "";
  const status = termiiStatus(raw);
  if (ref === undefined || ref === null || ref === "" || !status) return null;
  return { ref: String(ref), status, detail: raw };
}
