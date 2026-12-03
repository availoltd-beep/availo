/**
 * TOTP second factor for console administrators (NFR-SEC-03, go-live handover §4 item 11).
 */
import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate, seed, SEED } from "@availo/db";
import { AppModule } from "../src/app.module.js";
import { base32, fromBase32, matchTotp, stepAt, totpAt } from "../src/admin/totp.js";
import { loadConfig } from "../src/config.js";
import { DevSmsSender } from "../src/sms/sms.js";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/availo_test";
const T0 = new Date("2029-12-31T12:00:00Z");
const clock = { t: T0, now() { return this.t; }, advance(s: number) { this.t = new Date(this.t.getTime() + s * 1000); } };
const sms = new DevSmsSender();
const pool = new pg.Pool({ connectionString: DATABASE_URL });
let app: INestApplication;

const http = () => request(app.getHttpServer());
const ADMIN = SEED.admins[0].mobile;
const lastCode = (m: string) => /\b(\d{6})\b/.exec(sms.lastTo(m)?.body ?? "")?.[1] ?? "";

async function otp(mobile = ADMIN) {
  await http().post("/auth/otp/request").send({ mobile }).expect(202);
  return http().post("/admin/auth/verify").send({ mobile, code: lastCode(mobile) }).expect(200);
}
const codeFor = (secret: string, offset = 0) => totpAt(fromBase32(secret), stepAt(clock.now()) + offset);

beforeAll(async () => {
  const mod = await Test.createTestingModule({
    imports: [AppModule.forRoot(loadConfig({ NODE_ENV: "test", DATABASE_URL }), { clock, sms })],
  }).compile();
  app = mod.createNestApplication({ logger: false });
  await app.init();
});
beforeEach(async () => {
  clock.t = T0;
  sms.outbox.length = 0;
  const c = await pool.connect();
  try {
    await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(c);
    await seed(c);
  } finally { c.release(); }
});
afterAll(async () => { await app.close(); await pool.end(); });

describe("TOTP (RFC 6238)", () => {
  it("matches the RFC 6238 SHA-1 test vectors", () => {
    const secret = Buffer.from("12345678901234567890");
    expect(totpAt(secret, Math.floor(59 / 30))).toBe("287082");
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(totpAt(secret, Math.floor(2000000000 / 30))).toBe("279037");
  });
  it("round-trips base32 and allows one step of drift, never a used step", () => {
    const secret = Buffer.from("12345678901234567890");
    expect(fromBase32(base32(secret))).toEqual(secret);
    const now = new Date(1111111109_000);
    const s = stepAt(now);
    expect(matchTotp(secret, totpAt(secret, s - 1), now, null)).toBe(s - 1);
    expect(matchTotp(secret, totpAt(secret, s + 1), now, null)).toBe(s + 1);
    expect(matchTotp(secret, totpAt(secret, s - 2), now, null)).toBeNull();
    expect(matchTotp(secret, totpAt(secret, s), now, s)).toBeNull();
    expect(matchTotp(secret, "12345", now, null)).toBeNull();
  });
});

describe("Console sign-in with a second factor", () => {
  it("enrols on the first sign-in, stores the secret encrypted, and audits the enrolment", async () => {
    const r = await otp();
    expect(r.body).toMatchObject({ status: "mfa_enrolment_required" });
    expect(r.body.accessToken).toBeUndefined();
    expect(r.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/Availo%20console.*secret=[A-Z2-7]+.*issuer=Availo%20console/);
    const { rows: [row] } = await pool.query("SELECT totp_secret_ciphertext, totp_enrolled_at FROM staff_account WHERE mobile_e164 = $1", [ADMIN]);
    expect(row.totp_enrolled_at).toBeNull();
    expect(row.totp_secret_ciphertext).not.toContain(r.body.secret);

    const m = await http().post("/admin/auth/mfa").send({ mfaToken: r.body.mfaToken, code: codeFor(r.body.secret) }).expect(200);
    expect(m.body.admin.role).toBe("platform_admin");
    await http().get("/admin/me").set("Authorization", `Bearer ${m.body.accessToken}`).expect(200);
    const { rows: audit } = await pool.query("SELECT action FROM audit_log WHERE action = 'admin.mfa_enrolled'");
    expect(audit).toHaveLength(1);
  });

  it("asks an enrolled administrator for a code without issuing a new secret, and refuses a code used before", async () => {
    const first = await otp();
    const secret = first.body.secret as string;
    await http().post("/admin/auth/mfa").send({ mfaToken: first.body.mfaToken, code: codeFor(secret) }).expect(200);

    clock.advance(61);
    const again = await otp();
    expect(again.body.status).toBe("mfa_required");
    expect(again.body.secret).toBeUndefined();
    await http().post("/admin/auth/mfa").send({ mfaToken: again.body.mfaToken, code: codeFor(secret) }).expect(200);
    // The same code a second time, within its window.
    await http().post("/admin/auth/mfa").send({ mfaToken: again.body.mfaToken, code: codeFor(secret) }).expect(401);
  });

  it("does not accept a code from a secret that was offered but never confirmed", async () => {
    const offered = await otp();
    clock.advance(61);
    const second = await otp();
    expect(second.body.status).toBe("mfa_enrolment_required");
    expect(second.body.secret).not.toBe(offered.body.secret);
    const r = await http().post("/admin/auth/mfa").send({ mfaToken: second.body.mfaToken, code: codeFor(offered.body.secret) }).expect(401);
    expect(r.body.error.code).toBe("MFA_INVALID");
  });

  it("locks the factor for 15 minutes after five wrong codes", async () => {
    const r = await otp();
    const wrong = codeFor(r.body.secret) === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await http().post("/admin/auth/mfa").send({ mfaToken: r.body.mfaToken, code: wrong }).expect(401);
    const locked = await http().post("/admin/auth/mfa").send({ mfaToken: r.body.mfaToken, code: codeFor(r.body.secret) }).expect(429);
    expect(locked.body.error.code).toBe("MFA_LOCKED");
    clock.advance(15 * 60 + 1);
    const fresh = await otp();
    await http().post("/admin/auth/mfa").send({ mfaToken: fresh.body.mfaToken, code: codeFor(fresh.body.secret) }).expect(200);
  });

  it("refuses an expired MFA step, and a token without the second factor at the console", async () => {
    const r = await otp();
    clock.advance(11 * 60);
    const e = await http().post("/admin/auth/mfa").send({ mfaToken: r.body.mfaToken, code: codeFor(r.body.secret) }).expect(401);
    expect(e.body.error.code).toBe("MFA_EXPIRED");
    // The MFA step token itself never opens the console.
    await http().get("/admin/me").set("Authorization", `Bearer ${r.body.mfaToken}`).expect(401);
  });
});
