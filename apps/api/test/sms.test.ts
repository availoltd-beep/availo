/**
 * Termii adapter and delivery reports: US-001 (OTP by SMS), US-033 (pass copy), US-059
 * and NFR-AVL-05 (per-channel delivery status, the defence for any charge).
 */
import "reflect-metadata";
import { createHmac } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate, seed, SEED } from "@availo/db";
import { AppModule } from "../src/app.module.js";
import { loadConfig } from "../src/config.js";
import { TermiiSmsSender, parseTermiiReport, termiiStatus, verifyTermiiSignature } from "../src/sms/termii.js";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/availo_test";
const SECRET = "termii-test-secret";
const TERMII_ENV = {
  SMS_PROVIDER: "termii", TERMII_API_KEY: "TLtestkey", TERMII_SENDER_ID: "Availo",
  TERMII_BASE_URL: "https://termii.example", TERMII_SECRET_KEY: SECRET,
};

type Call = { url: string; body: Record<string, unknown> };
function fakeTermii(reply: (n: number) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    const r = reply(calls.length);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, fetch: f };
}

describe("TermiiSmsSender", () => {
  it("sends on the DND route as plain text, without the leading +, and returns Termii's message id", async () => {
    const t = fakeTermii(() => ({ status: 200, body: { code: "ok", message_id: "3017544054459856834", message: "Successfully Sent", balance: 9, user: "Availo" } }));
    const s = new TermiiSmsSender({ apiKey: "k", senderId: "Availo", baseUrl: "https://termii.example/", channel: "dnd", fetch: t.fetch });
    const r = await s.send({ to: "+2348030000001", body: "Your Availo code is 123456.", purpose: "otp" });
    expect(r).toEqual({ providerRef: "3017544054459856834", status: "sent" });
    expect(t.calls[0]!.url).toBe("https://termii.example/api/sms/send");
    expect(t.calls[0]!.body).toEqual({ api_key: "k", to: "2348030000001", from: "Availo", sms: "Your Availo code is 123456.", type: "plain", channel: "dnd" });
  });

  it("prefers message_id_str, which keeps large ids exact", async () => {
    const t = fakeTermii(() => ({ status: 200, body: { message_id: 3017544054459856000, message_id_str: "3017544054459856834" } }));
    const s = new TermiiSmsSender({ apiKey: "k", senderId: "Availo", baseUrl: "https://termii.example", channel: "dnd", fetch: t.fetch });
    expect((await s.send({ to: "+2348030000001", body: "x", purpose: "pass" })).providerRef).toBe("3017544054459856834");
  });

  it("throws on a refusal, without the message text or the API key in the error", async () => {
    const t = fakeTermii(() => ({ status: 400, body: { message: "Sender ID not approved" } }));
    const s = new TermiiSmsSender({ apiKey: "secretkey", senderId: "Availo", baseUrl: "https://termii.example", channel: "dnd", fetch: t.fetch });
    const err = await s.send({ to: "+2348030000001", body: "code 654321", purpose: "otp" }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("Sender ID not approved");
    expect((err as Error).message).not.toContain("654321");
    expect((err as Error).message).not.toContain("secretkey");
  });
});

describe("Termii delivery reports", () => {
  it("maps every documented status", () => {
    expect(termiiStatus("Delivered")).toBe("delivered");
    expect(termiiStatus("Message Sent")).toBe("sent");
    expect(termiiStatus("Message Failed")).toBe("failed");
    expect(termiiStatus("DND Active on Phone Number")).toBe("rejected");
    expect(termiiStatus("Rejected")).toBe("rejected");
    expect(termiiStatus("Expired")).toBe("expired");
    expect(termiiStatus("Received")).toBeNull();
  });

  it("verifies HMAC-SHA512 in hex or base64 and refuses anything else", () => {
    const raw = Buffer.from(JSON.stringify({ message_id: "1", status: "Delivered" }));
    const digest = createHmac("sha512", SECRET).update(raw).digest();
    const hex = digest.toString("hex");
    expect(verifyTermiiSignature(raw, hex, SECRET)).toBe(true);
    expect(verifyTermiiSignature(raw, hex.toUpperCase(), SECRET)).toBe(true);
    expect(verifyTermiiSignature(raw, digest.toString("base64"), SECRET)).toBe(true);
    expect(verifyTermiiSignature(raw, hex, "other")).toBe(false);
    expect(verifyTermiiSignature(Buffer.from("{}"), hex, SECRET)).toBe(false);
    expect(verifyTermiiSignature(raw, undefined, SECRET)).toBe(false);
    expect(verifyTermiiSignature(raw, hex, "")).toBe(false);
  });

  it("reads message_id, falling back to id", () => {
    expect(parseTermiiReport(Buffer.from(JSON.stringify({ id: "9", status: "Expired" })))).toEqual({ ref: "9", status: "expired", detail: "Expired" });
    expect(parseTermiiReport(Buffer.from(JSON.stringify({ status: "Delivered" })))).toBeNull();
  });
});

describe("Configuration", () => {
  const prod = {
    NODE_ENV: "production", DATABASE_URL: "postgres://x", JWT_SECRET: "j".repeat(40), OTP_PEPPER: "p",
    PASS_SIGNING_KEY: "ab".repeat(32), PASS_MASTER_KEY: "cd".repeat(32), APP_BASE_URL: "https://app.availosolutions.com",
    PAYSTACK_SECRET_KEY: "sk_test_real", PAYMENT_FALLBACK_EMAIL_DOMAIN: "availosolutions.com",
  };
  it("starts in production with Termii fully configured", () => {
    const c = loadConfig({ ...prod, ...TERMII_ENV });
    expect(c.smsProvider).toBe("termii");
    expect(c.sms.termii).toMatchObject({ senderId: "Availo", channel: "dnd" });
  });
  it("starts without the Termii secret key, which only delivery reports need", () => {
    expect(loadConfig({ ...prod, ...TERMII_ENV, TERMII_SECRET_KEY: "" }).sms.termii?.secretKey).toBeNull();
  });
  it("refuses dev SMS, a partial Termii set-up, plain http and unknown providers in production", () => {
    expect(() => loadConfig(prod)).toThrow(/SMS_PROVIDER=dev/);
    expect(() => loadConfig({ ...prod, ...TERMII_ENV, TERMII_API_KEY: "" })).toThrow(/TERMII_API_KEY/);
    expect(() => loadConfig({ ...prod, ...TERMII_ENV, TERMII_BASE_URL: "http://x" })).toThrow(/https/);
    expect(() => loadConfig({ ...prod, ...TERMII_ENV, TERMII_SENDER_ID: "AvailoParkingNG" })).toThrow(/3–11/);
    expect(() => loadConfig({ ...prod, SMS_PROVIDER: "twilio" })).toThrow(/dev or termii/);
  });
});

describe("Delivery records over HTTP", () => {
  const termii = fakeTermii((n) => ({ status: 200, body: { message_id_str: `ref-${Date.now()}-${n}` } }));
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  let app: INestApplication;

  const sign = (body: unknown) => {
    const raw = JSON.stringify(body);
    return { raw, sig: createHmac("sha512", SECRET).update(raw).digest("hex") };
  };
  const report = (body: unknown, sig?: string) => {
    const s = sign(body);
    return request(app.getHttpServer()).post("/webhooks/termii")
      .set("Content-Type", "application/json").set("X-Termii-Signature", sig ?? s.sig).send(s.raw);
  };

  beforeAll(async () => {
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL, ...TERMII_ENV });
    const sender = new TermiiSmsSender({ apiKey: "k", senderId: "Availo", baseUrl: "https://termii.example", channel: "dnd", fetch: termii.fetch });
    const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(config, { sms: sender })] }).compile();
    app = mod.createNestApplication({ logger: false, rawBody: true });
    await app.init();
  });
  beforeEach(async () => {
    const c = await pool.connect();
    try {
      await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
      await migrate(c);
      await seed(c);
    } finally { c.release(); }
  });
  afterAll(async () => { await app.close(); await pool.end(); });

  async function sendOtp() {
    await request(app.getHttpServer()).post("/auth/otp/request").send({ mobile: SEED.drivers[0]!.mobile }).expect(202);
    const { rows } = await pool.query("SELECT * FROM notification_delivery ORDER BY created_at DESC LIMIT 1");
    return rows[0] as Record<string, string>;
  }

  it("records an OTP send by provider reference, never its text", async () => {
    const row = await sendOtp();
    expect(row).toMatchObject({ channel: "sms", purpose: "otp", provider: "termii", status: "sent" });
    expect(row.provider_ref).toMatch(/^ref-/);
    const code = /\b(\d{6})\b/.exec(String(termii.calls.at(-1)!.body.sms))![1]!;
    expect(JSON.stringify(row)).not.toContain(code);
    expect(`+${String(termii.calls.at(-1)!.body.to)}`).toBe(row.recipient);
  });

  it("refuses a report whose signature does not verify, and changes nothing", async () => {
    const row = await sendOtp();
    await report({ message_id: row.provider_ref, status: "Delivered" }, "00".repeat(64)).expect(401);
    const { rows: [after] } = await pool.query("SELECT status FROM notification_delivery WHERE id = $1", [row.id]);
    expect(after.status).toBe("sent");
  });

  it("marks a message delivered, and a repeated or late report never changes a final status", async () => {
    const row = await sendOtp();
    expect((await report({ message_id: row.provider_ref, status: "Delivered" }).expect(200)).body).toEqual({ received: true, matched: true });
    expect((await report({ message_id: row.provider_ref, status: "Delivered" }).expect(200)).body.matched).toBe(false);
    await report({ message_id: row.provider_ref, status: "Message Sent" }).expect(200);
    await report({ message_id: row.provider_ref, status: "Message Failed" }).expect(200);
    const { rows: [after] } = await pool.query("SELECT status, status_detail FROM notification_delivery WHERE id = $1", [row.id]);
    expect(after).toEqual({ status: "delivered", status_detail: "Delivered" });
  });

  it("records a DND block as rejected", async () => {
    const row = await sendOtp();
    await report({ message_id: row.provider_ref, status: "DND Active on Phone Number" }).expect(200);
    const { rows: [after] } = await pool.query("SELECT status FROM notification_delivery WHERE id = $1", [row.id]);
    expect(after.status).toBe("rejected");
  });

  it("answers the load balancer's health check", async () => {
    expect((await request(app.getHttpServer()).get("/health").expect(200)).body).toEqual({ status: "ok" });
  });

  it("acknowledges reports for unknown messages and inbound messages without acting on them", async () => {
    expect((await report({ message_id: "nope", status: "Delivered" }).expect(200)).body.matched).toBe(false);
    expect((await report({ id: "x", status: "Received" }).expect(200)).body.matched).toBe(false);
  });
});

describe("Error reports", () => {
  it("strip bodies, query strings, auth and signature headers and user data before sending", async () => {
    const { scrub } = await import("../src/common/sentry.js");
    const e = scrub({
      type: undefined,
      request: { data: { code: "123456" }, query_string: "pin=1", cookies: { a: "b" }, headers: { Authorization: "Bearer x", "x-termii-signature": "s", "user-agent": "ua" } },
      user: { id: "u" },
    } as never) as { request: Record<string, unknown> & { headers: Record<string, string> }; user?: unknown };
    expect(e.request.data).toBeUndefined();
    expect(e.request.query_string).toBeUndefined();
    expect(e.request.cookies).toBeUndefined();
    expect(e.request.headers).toEqual({ "user-agent": "ua" });
    expect(e.user).toBeUndefined();
  });
});

describe("Delivery reports without a Termii secret key", () => {
  it("are all refused, even with a signature", async () => {
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL, ...TERMII_ENV, TERMII_SECRET_KEY: "" });
    const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(config, { sms: new TermiiSmsSender({ apiKey: "k", senderId: "Availo", baseUrl: "https://termii.example", channel: "dnd", fetch: fakeTermii(() => ({ status: 200, body: { message_id: "1" } })).fetch }) })] }).compile();
    const app = mod.createNestApplication({ logger: false, rawBody: true });
    await app.init();
    try {
      const raw = JSON.stringify({ message_id: "1", status: "Delivered" });
      for (const key of ["", SECRET]) {
        await request(app.getHttpServer()).post("/webhooks/termii").set("Content-Type", "application/json")
          .set("X-Termii-Signature", createHmac("sha512", key).update(raw).digest("hex")).send(raw).expect(401);
      }
    } finally { await app.close(); }
  });
});

describe("When the SMS provider refuses an OTP", () => {
  it("says so plainly, records the failure, and lets the driver try again at once", async () => {
    const failing = fakeTermii(() => ({ status: 400, body: { message: "Sender ID not approved" } }));
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL, ...TERMII_ENV });
    const sender = new TermiiSmsSender({ apiKey: "k", senderId: "Availo", baseUrl: "https://termii.example", channel: "dnd", fetch: failing.fetch });
    const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(config, { sms: sender })] }).compile();
    const app = mod.createNestApplication({ logger: false });
    await app.init();
    const pool = new pg.Pool({ connectionString: DATABASE_URL });
    try {
      const c = await pool.connect();
      try { await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public"); await migrate(c); await seed(c); } finally { c.release(); }
      const mobile = SEED.drivers[0]!.mobile;
      const r = await request(app.getHttpServer()).post("/auth/otp/request").send({ mobile }).expect(502);
      expect(r.body.error.code).toBe("SMS_UNAVAILABLE");
      await request(app.getHttpServer()).post("/auth/otp/request").send({ mobile }).expect(502); // not throttled
      const { rows } = await pool.query("SELECT status, status_detail FROM notification_delivery");
      expect(rows[0]).toMatchObject({ status: "failed" });
      expect(rows[0].status_detail).toContain("Sender ID not approved");
      expect((await pool.query("SELECT count(*)::int AS n FROM otp_challenge")).rows[0].n).toBe(0);
    } finally { await app.close(); await pool.end(); }
  });
});
