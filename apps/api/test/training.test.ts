/**
 * Health Safety training requests from the website: a place on a course or group training,
 * the spam limits, and the console's view of what came in.
 */
import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate, seed, SEED } from "@availo/db";
import { AppModule } from "../src/app.module.js";
import { fromBase32, stepAt, totpAt } from "../src/admin/totp.js";
import { loadConfig } from "../src/config.js";
import { DevSmsSender } from "../src/sms/sms.js";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/availo_test";
const T0 = new Date("2029-12-31T12:00:00Z");
const clock = { t: T0, now() { return this.t; }, advance(s: number) { this.t = new Date(this.t.getTime() + s * 1000); } };
const sms = new DevSmsSender();
const pool = new pg.Pool({ connectionString: DATABASE_URL });
let app: INestApplication;
const http = () => request(app.getHttpServer());

function send(fields: Record<string, unknown> = {}, ip = "198.51.100.9") {
  return http().post("/training-enquiries").set("CF-Connecting-IP", ip).send({
    audience: "group", name: "Ngozi Eze", organisation: "Lagos State Ministry of Transport", organisationType: "government",
    mobile: "0803 123 4567", email: "ngozi@example.com", people: 40, courses: ["cpr_aed", "road_crash"],
    location: "Alausa, Ikeja", preferredMonth: "2030-02", message: "Two shifts of 20.", consent: "yes", ...fields,
  });
}
async function adminToken() {
  const r = await http().post("/admin/auth/login").send({ username: SEED.admins[0].username, password: SEED.admins[0].password }).expect(200);
  const m = await http().post("/admin/auth/mfa").send({ mfaToken: r.body.mfaToken, code: totpAt(fromBase32(r.body.secret), stepAt(clock.now())) }).expect(200);
  return m.body.accessToken as string;
}

beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(loadConfig({ NODE_ENV: "test", DATABASE_URL }), { clock, sms })] }).compile();
  app = mod.createNestApplication({ logger: false });
  await app.init();
});
beforeEach(async () => {
  clock.t = T0;
  const c = await pool.connect();
  try { await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;"); await migrate(c); await seed(c); } finally { c.release(); }
});
afterAll(async () => { await app.close(); await pool.end(); });

describe("Training requests", () => {
  it("stores a group request and shows it in the console, newest first, with a status trail", async () => {
    const r = await send().expect(201);
    expect(r.body.reference).toMatch(/^AV-T-\d{6}$/);
    const token = await adminToken();
    const list = await http().get("/admin/training-enquiries").set("Authorization", `Bearer ${token}`).expect(200);
    expect(list.body.newCount).toBe(1);
    const row = list.body.requests[0];
    expect(row).toMatchObject({ reference: r.body.reference, audience: "group", organisation: "Lagos State Ministry of Transport", people: 40, courses: ["cpr_aed", "road_crash"], status: "new" });
    const one = await http().get(`/admin/training-enquiries/${row.id}`).set("Authorization", `Bearer ${token}`).expect(200);
    expect(one.body).toMatchObject({ mobile: "+2348031234567", preferredMonth: "2030-02", location: "Alausa, Ikeja" });
    const done = await http().post(`/admin/training-enquiries/${row.id}/status`).set("Authorization", `Bearer ${token}`).send({ status: "contacted" }).expect(200);
    expect(done.body.status).toBe("contacted");
    const { rows } = await pool.query("SELECT action FROM audit_log WHERE entity = 'training_enquiry'");
    expect(rows.map((x) => x.action)).toEqual(["training.status"]);
  });

  it("takes a person booking for themselves, without an organisation, and caps the group at ten", async () => {
    await send({ audience: "individual", organisation: "", organisationType: "", people: 30, courses: ["parents"] }).expect(201);
    const { rows: [e] } = await pool.query("SELECT organisation, people FROM training_enquiry");
    expect(e).toEqual({ organisation: null, people: 10 });
  });

  it("explains what to fix", async () => {
    const r = await send({ organisation: "", courses: [], mobile: "12", consent: undefined, preferredMonth: "Feb" }).expect(400);
    const paths = r.body.error.fields.map((f: { path: string }) => f.path).sort();
    expect(paths).toEqual(["consent", "courses", "mobile", "preferredMonth"]);
    expect((await send({ organisation: "" }).expect(400)).body.error.fields[0].path).toBe("organisation");
  });

  it("answers a bot that fills the hidden field without storing anything", async () => {
    await send({ website: "http://spam.example" }).expect(201);
    expect((await pool.query("SELECT 1 FROM training_enquiry")).rowCount).toBe(0);
  });

  it("limits each sender to five an hour", async () => {
    for (let i = 0; i < 5; i++) await send().expect(201);
    expect((await send().expect(429)).body.error.code).toBe("TOO_MANY_ENQUIRIES");
    await send({}, "203.0.113.50").expect(201);
    clock.advance(3601);
    await send().expect(201);
  });

  it("is for administrators only in the console", async () => {
    await http().get("/admin/training-enquiries").expect(401);
  });
});
