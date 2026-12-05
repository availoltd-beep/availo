/**
 * Console and gate accounts by username and password: sign-up waiting for approval, sign-in,
 * reset links issued by a platform administrator, and attendants set up in the console.
 */
import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate, seed, SEED, type SeedResult } from "@availo/db";
import { AppModule } from "../src/app.module.js";
import { fromBase32, stepAt, totpAt } from "../src/admin/totp.js";
import { hashPassword, passwordProblem, verifyPassword } from "../src/auth/password.js";
import { loadConfig } from "../src/config.js";
import { DevSmsSender } from "../src/sms/sms.js";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/availo_test";
const T0 = new Date("2029-12-31T12:00:00Z");
const clock = { t: T0, now() { return this.t; }, advance(s: number) { this.t = new Date(this.t.getTime() + s * 1000); } };
const pool = new pg.Pool({ connectionString: DATABASE_URL });
let app: INestApplication;
let seeded: SeedResult;
const http = () => request(app.getHttpServer());
const ADMIN = SEED.admins[0];

/** Username, password and (first time) authenticator enrolment; returns a console token. */
const secrets = new Map<string, string>();
async function signIn(username: string, password: string) {
  const r = await http().post("/admin/auth/login").send({ username, password }).expect(200);
  if (r.body.secret) secrets.set(username, r.body.secret);
  clock.advance(31);
  const code = totpAt(fromBase32(secrets.get(username)!), stepAt(clock.now()));
  const m = await http().post("/admin/auth/mfa").send({ mfaToken: r.body.mfaToken, code }).expect(200);
  return { Authorization: `Bearer ${m.body.accessToken}` };
}
const register = (fields: Record<string, string>, ip = "198.51.100.20") =>
  http().post("/admin/auth/register").set("CF-Connecting-IP", ip).send({ name: "Kemi Ade", username: "kemi.ade", password: "a-long-new-password", ...fields });

beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(loadConfig({ NODE_ENV: "test", DATABASE_URL }), { clock, sms: new DevSmsSender() })] }).compile();
  app = mod.createNestApplication({ logger: false });
  await app.init();
});
beforeEach(async () => {
  clock.t = T0;
  secrets.clear();
  const c = await pool.connect();
  try { await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;"); await migrate(c); seeded = await seed(c); } finally { c.release(); }
});
afterAll(async () => { await app.close(); await pool.end(); });

describe("Passwords", () => {
  it("are stored as scrypt hashes that verify only the right password", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(h).not.toContain("correct");
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("Correct horse battery", h)).toBe(false);
    expect(await verifyPassword("anything", null)).toBe(false);
    expect(await hashPassword("correct horse battery")).not.toBe(h); // salted
  });
  it("must be 10+ characters, not common, and not contain the username", () => {
    expect(passwordProblem("short")).toMatch(/10 characters/);
    expect(passwordProblem("password123")).toMatch(/too easy/);
    expect(passwordProblem("aaaaaaaaaaaa")).toMatch(/too easy/);
    expect(passwordProblem("kemi.ade-2030!", "kemi.ade")).toMatch(/username/);
    expect(passwordProblem("lagos lagoon at dawn", "kemi.ade")).toBeNull();
  });
});

describe("Console sign-in", () => {
  it("takes a username and password, then the authenticator; the old SMS route is gone", async () => {
    const auth = await signIn(ADMIN.username, ADMIN.password);
    expect((await http().get("/admin/me").set(auth).expect(200)).body.name).toBe(ADMIN.name);
    await http().post("/admin/auth/verify").send({ mobile: ADMIN.mobile, code: "000000" }).expect(404);
  });

  it("answers a wrong password and an unknown username the same way, and locks after five", async () => {
    const bad = await http().post("/admin/auth/login").send({ username: ADMIN.username, password: "wrong-password" }).expect(401);
    const unknown = await http().post("/admin/auth/login").send({ username: "no.such.person", password: "wrong-password" }).expect(401);
    expect(bad.body.error).toEqual(unknown.body.error);
    for (let i = 0; i < 4; i++) await http().post("/admin/auth/login").send({ username: ADMIN.username, password: "wrong-password" }).expect(401);
    expect((await http().post("/admin/auth/login").send({ username: ADMIN.username, password: ADMIN.password }).expect(429)).body.error.code).toBe("LOGIN_LOCKED");
    clock.advance(15 * 60 + 1);
    await http().post("/admin/auth/login").send({ username: ADMIN.username, password: ADMIN.password }).expect(200);
  });

  it("accepts the username in any case and with spaces around it", async () => {
    await http().post("/admin/auth/login").send({ username: "  ADMIN ", password: ADMIN.password }).expect(200);
  });
});

describe("Console sign-up", () => {
  it("creates a pending account that cannot sign in until a platform administrator approves it", async () => {
    expect((await register({}).expect(201)).body).toEqual({ status: "pending" });
    const pending = await http().post("/admin/auth/login").send({ username: "kemi.ade", password: "a-long-new-password" }).expect(403);
    expect(pending.body.error.code).toBe("ACCOUNT_PENDING");
    // A wrong password does not reveal that the account is pending.
    expect((await http().post("/admin/auth/login").send({ username: "kemi.ade", password: "not-it-at-all" }).expect(401)).body.error.code).toBe("LOGIN_FAILED");

    const admin = await signIn(ADMIN.username, ADMIN.password);
    const list = (await http().get("/admin/accounts").set(admin).expect(200)).body as Array<{ id: string; username: string; status: string }>;
    const kemi = list.find((a) => a.username === "kemi.ade")!;
    expect(kemi.status).toBe("pending");
    expect(list[0]!.username).toBe("kemi.ade"); // pending first
    await http().post(`/admin/accounts/${kemi.id}/approve`).set(admin).send({ role: "ops_admin" }).expect(200);

    const ops = await signIn("kemi.ade", "a-long-new-password");
    expect((await http().get("/admin/me").set(ops).expect(200)).body.role).toBe("ops_admin");
    // An operations administrator cannot manage accounts.
    expect((await http().get("/admin/accounts").set(ops).expect(403)).body.error.code).toBe("PLATFORM_ADMIN_ONLY");
    const { rows } = await pool.query("SELECT action FROM audit_log WHERE entity = 'staff_account' ORDER BY created_at, id");
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["account.requested", "account.approved"]));
  });

  it("refuses a taken username, a weak password and a malformed username, and limits sign-ups per sender", async () => {
    expect((await register({ username: "admin" }).expect(409)).body.error.code).toBe("USERNAME_TAKEN");
    expect((await register({ password: "password123" }).expect(400)).body.error.fields[0].path).toBe("password");
    expect((await register({ username: "a b" }).expect(400)).body.error.fields[0].path).toBe("username");
    for (let i = 0; i < 3; i++) await register({ username: `person${i}` }).expect(201);
    expect((await register({ username: "person9" }).expect(429)).body.error.code).toBe("TOO_MANY_REGISTRATIONS");
    await register({ username: "person9" }, "203.0.113.50").expect(201);
  });

  it("can be rejected, and a rejected account cannot sign in", async () => {
    await register({}).expect(201);
    const admin = await signIn(ADMIN.username, ADMIN.password);
    const kemi = (await http().get("/admin/accounts").set(admin)).body.find((a: { username: string }) => a.username === "kemi.ade");
    const after = (await http().post(`/admin/accounts/${kemi.id}/reject`).set(admin).send({}).expect(200)).body;
    expect(after.find((a: { id: string }) => a.id === kemi.id).status).toBe("off");
    expect((await http().post("/admin/auth/login").send({ username: "kemi.ade", password: "a-long-new-password" }).expect(403)).body.error.code).toBe("ACCOUNT_DISABLED");
    await http().post(`/admin/accounts/${kemi.id}/approve`).set(admin).send({ role: "ops_admin" }).expect(409);
  });
});

describe("Password reset links", () => {
  it("are issued by a platform administrator, work once, within a day, and set a new password", async () => {
    await register({}).expect(201);
    const admin = await signIn(ADMIN.username, ADMIN.password);
    const kemi = (await http().get("/admin/accounts").set(admin)).body.find((a: { username: string }) => a.username === "kemi.ade");
    await http().post(`/admin/accounts/${kemi.id}/approve`).set(admin).send({ role: "ops_admin" }).expect(200);

    const issued = (await http().post(`/admin/accounts/${kemi.id}/reset-link`).set(admin).send({}).expect(200)).body;
    expect(issued.link).toMatch(/^http:\/\/localhost:5175\/reset\?token=[\w-]{40,}$/);
    const token = new URL(issued.link).searchParams.get("token")!;
    expect((await http().get(`/admin/auth/reset/${token}`).expect(200)).body).toEqual({ username: "kemi.ade", name: "Kemi Ade" });
    expect((await http().post("/admin/auth/reset").send({ token, password: "short" }).expect(400)).body.error.fields[0].path).toBe("password");
    await http().post("/admin/auth/reset").send({ token, password: "brand new passphrase" }).expect(200);
    await http().post("/admin/auth/reset").send({ token, password: "another new passphrase" }).expect(410);
    await http().post("/admin/auth/login").send({ username: "kemi.ade", password: "a-long-new-password" }).expect(401);
    await http().post("/admin/auth/login").send({ username: "kemi.ade", password: "brand new passphrase" }).expect(200);

    // A newer link replaces an older one, and links expire after 24 hours.
    const one = new URL((await http().post(`/admin/accounts/${kemi.id}/reset-link`).set(admin).send({})).body.link).searchParams.get("token")!;
    const two = new URL((await http().post(`/admin/accounts/${kemi.id}/reset-link`).set(admin).send({})).body.link).searchParams.get("token")!;
    await http().get(`/admin/auth/reset/${one}`).expect(410);
    clock.advance(24 * 3600 + 1);
    await http().get(`/admin/auth/reset/${two}`).expect(410);
    // Only a hash of each link's token is stored.
    expect((await pool.query("SELECT count(*)::int AS n FROM staff_password_reset WHERE token_hash = $1", [token])).rows[0].n).toBe(0);
  });

  it("can also clear an administrator's authenticator, and never leaves the platform without a platform administrator", async () => {
    const admin = await signIn(ADMIN.username, ADMIN.password);
    const me = (await http().get("/admin/accounts").set(admin)).body.find((a: { username: string }) => a.username === ADMIN.username);
    expect((await http().post(`/admin/accounts/${me.id}/deactivate`).set(admin).send({}).expect(409)).body.error.code).toBe("NOT_YOURSELF");
    expect((await http().post(`/admin/accounts/${me.id}/role`).set(admin).send({ role: "ops_admin" }).expect(409)).body.error.code).toBe("LAST_PLATFORM_ADMIN");
    await http().post(`/admin/accounts/${me.id}/reset-authenticator`).set(admin).send({}).expect(200);
    const again = await http().post("/admin/auth/login").send({ username: ADMIN.username, password: ADMIN.password }).expect(200);
    expect(again.body.status).toBe("mfa_enrolment_required");
  });
});

describe("Gate attendants in the console", () => {
  it("are created with a username and password, can have the password changed, and can be switched off", async () => {
    const admin = await signIn(ADMIN.username, ADMIN.password);
    const r = await http().post(`/admin/locations/${seeded.lotId}/attendants`).set(admin).send({ name: "Bola Gate", username: "Bola.Gate", password: "gate-password-one" }).expect(201);
    const loc = (await http().get(`/admin/locations/${seeded.lotId}`).set(admin).expect(200)).body;
    expect(loc.attendants).toEqual([expect.objectContaining({ id: r.body.id, name: "Bola Gate", username: "bola.gate", active: true })]);
    expect((await http().post(`/admin/locations/${seeded.lotId}/attendants`).set(admin).send({ name: "Someone", username: "bola.gate", password: "gate-password-two" }).expect(409)).body.error.code).toBe("USERNAME_TAKEN");

    const { rows: [before] } = await pool.query("SELECT password_hash FROM staff_account WHERE id = $1", [r.body.id]);
    await http().post(`/admin/attendants/${r.body.id}/password`).set(admin).send({ password: "gate-password-new" }).expect(200);
    const { rows: [after] } = await pool.query("SELECT password_hash FROM staff_account WHERE id = $1", [r.body.id]);
    expect(await verifyPassword("gate-password-new", after.password_hash)).toBe(true);
    expect(after.password_hash).not.toBe(before.password_hash);

    await http().post(`/admin/attendants/${r.body.id}/deactivate`).set(admin).send({}).expect(200);
    const actions = (await pool.query("SELECT action FROM audit_log WHERE entity = 'staff_account' AND entity_id = $1 ORDER BY created_at, id", [r.body.id])).rows.map((x) => x.action);
    expect(actions).toEqual(["attendant.create", "attendant.password", "attendant.deactivate"]);
  });
});
