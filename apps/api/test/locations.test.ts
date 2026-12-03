/**
 * Locations over HTTP against real Postgres (US-137, US-138, US-139, US-011):
 * the public location picker, the console's Locations module and its audit, the
 * payment path decided per location, and the hard cap holding through a console
 * capacity edit that races bookings (US-023).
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
import { loadConfig } from "../src/config.js";
import { DevSmsSender } from "../src/sms/sms.js";
import { PassService } from "../src/passes/pass.service.js";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/availo_test";
const T0 = new Date("2029-12-31T12:00:00Z"); // Monday 13:00 WAT
const TUE_9 = "2030-01-01T09:00:00+01:00";
const SUN_10 = "2030-01-06T10:00:00+01:00";

const clock = { t: T0, now() { return this.t; } };
const sms = new DevSmsSender();
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 30 });
let app: INestApplication;
let seeded: SeedResult;

const http = () => request(app.getHttpServer());
const lastCode = (mobile: string) => /\b(\d{6})\b/.exec(sms.lastTo(mobile)?.body ?? "")?.[1] ?? "";

async function driverToken(mobile: string): Promise<string> {
  await http().post("/auth/otp/request").send({ mobile }).expect(202);
  const r = await http().post("/auth/otp/verify").send({ mobile, code: lastCode(mobile) }).expect(200);
  return r.body.accessToken as string;
}

async function adminToken(): Promise<string> {
  const mobile = SEED.admins[0].mobile;
  await http().post("/auth/otp/request").send({ mobile }).expect(202);
  const r = await http().post("/admin/auth/verify").send({ mobile, code: lastCode(mobile) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.status).toBe("mfa_enrolment_required");
  const code = totpAt(fromBase32(r.body.secret as string), stepAt(clock.now()));
  const m = await http().post("/admin/auth/mfa").send({ mfaToken: r.body.mfaToken, code });
  expect(m.status, JSON.stringify(m.body)).toBe(200);
  return m.body.accessToken as string;
}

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
    seeded = await seed(c);
  } finally {
    c.release();
  }
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("US-137 the driver picks a location first", () => {
  it("lists live locations without signing in, with what a driver needs to choose", async () => {
    const r = await http().get("/locations").expect(200);
    expect(r.body).toHaveLength(3);
    const scian = r.body.find((l: { id: string }) => l.id === seeded.locations.scian);
    expect(scian).toMatchObject({
      name: "SCIAN National Secretariat", profile: "open_field", status: "live", walletUserTypes: [],
      todayHours: "07:00–19:00", openNow: true,
      tariff: { hourlyRateKobo: "50000" },
    });
    expect(scian.zones.map((z: { code: string }) => z.code)).toEqual(["A", "B", "C"]);
    expect(scian.pools).toEqual([{ kind: "open", capacity: 18, freeNow: 18 }, { kind: "accessible", capacity: 2, freeNow: 2 }]);
  });

  it("hides drafts from drivers and refuses bookings at a paused location", async () => {
    const admin = await adminToken();
    const created = await http().post("/admin/locations").set("Authorization", `Bearer ${admin}`)
      .send({ propertyName: "Eko Mall", propertyKind: "business", name: "Eko Mall basement", slug: "eko-mall", profile: "open_field" }).expect(201);
    expect(created.body.status).toBe("draft");
    expect((await http().get("/locations").expect(200)).body.map((l: { id: string }) => l.id)).not.toContain(created.body.id);
    await http().get(`/locations/${created.body.id}`).expect(404);

    await http().post(`/admin/locations/${seeded.lotId}/status`).set("Authorization", `Bearer ${admin}`).send({ status: "paused" }).expect(200);
    const token = await driverToken(SEED.drivers[0].mobile);
    const r = await http().post("/reservations").set("Authorization", `Bearer ${token}`)
      .send({ lotId: seeded.lotId, vehicleId: seeded.users[0]!.vehicleId, start: TUE_9, hours: 1 }).expect(409);
    expect(r.body.error.code).toBe("LOCATION_NOT_BOOKABLE");
  });

  it("decides the payment path by location: the same staff driver uses the wallet at UNILAG and checkout at SCIAN", async () => {
    const token = await driverToken(SEED.drivers[0].mobile);
    const unilag = await http().get(`/lots/${seeded.lotId}/availability`).query({ start: TUE_9, hours: 2 }).set("Authorization", `Bearer ${token}`).expect(200);
    expect(unilag.body.paymentPath).toBe("wallet");
    const scian = await http().get(`/lots/${seeded.locations.scian}/availability`).query({ start: TUE_9, hours: 2 }).set("Authorization", `Bearer ${token}`).expect(200);
    expect(scian.body).toMatchObject({ paymentPath: "checkout", balanceBeforeKobo: null });
    // Staff draw on the open share at a site without a campus ring-fence.
    expect(scian.body.pools.map((p: { kind: string }) => p.kind)).toEqual(["open"]);
    const wallet = await http().post("/reservations").set("Authorization", `Bearer ${token}`)
      .send({ lotId: seeded.locations.scian, vehicleId: seeded.users[0]!.vehicleId, start: TUE_9, hours: 1 }).expect(422);
    expect(wallet.body.error.code).toBe("WALLET_PATH_NOT_AVAILABLE");
  });

  it("refuses a booking outside the location's opening hours (US-011)", async () => {
    const token = await driverToken(SEED.drivers[0].mobile);
    const r = await http().post("/reservations").set("Authorization", `Bearer ${token}`)
      .send({ lotId: seeded.lotId, vehicleId: seeded.users[0]!.vehicleId, start: SUN_10, hours: 1 }).expect(422);
    expect(r.body.error.code).toBe("OUTSIDE_OPENING_HOURS");
    const late = await http().get(`/lots/${seeded.lotId}/availability`).query({ start: "2030-01-01T20:00:00+01:00", hours: 2 })
      .set("Authorization", `Bearer ${token}`).expect(422);
    expect(late.body.error.code).toBe("OUTSIDE_OPENING_HOURS");
  });
});

describe("US-139 the console's Locations module", () => {
  it("accepts administrators only", async () => {
    await http().get("/admin/locations").expect(401);
    const driver = await driverToken(SEED.drivers[0].mobile);
    await http().get("/admin/locations").set("Authorization", `Bearer ${driver}`).expect(401);
    const mobile = SEED.drivers[0].mobile;
    clock.t = new Date(T0.getTime() + 61_000); // past the resend throttle
    await http().post("/auth/otp/request").send({ mobile }).expect(202);
    const r = await http().post("/admin/auth/verify").send({ mobile, code: lastCode(mobile) }).expect(403);
    expect(r.body.error.code).toBe("NOT_AN_ADMIN");
  });

  it("sets a new location up from draft to live, and drivers and the gate see it", async () => {
    const admin = await adminToken();
    const auth = { Authorization: `Bearer ${admin}` };
    const { body: loc } = await http().post("/admin/locations").set(auth)
      .send({ propertyName: "Eko Hotel", propertyKind: "hotel", name: "Eko Hotel public parking", slug: "eko-hotel", profile: "hotel", area: "Victoria Island" }).expect(201);
    expect(loc.pools.map((p: { kind: string; capacity: number }) => [p.kind, p.capacity])).toEqual([["open", 0], ["accessible", 0]]);

    const notReady = await http().post(`/admin/locations/${loc.id}/status`).set(auth).send({ status: "live" }).expect(409);
    expect(notReady.body.error.code).toBe("NOT_READY");
    expect(notReady.body.error.missing).toHaveLength(5);

    await http().put(`/admin/locations/${loc.id}/pools/campus`).set(auth).send({ capacity: 5 }).expect(422); // not a university
    await http().put(`/admin/locations/${loc.id}/pools/open`).set(auth).send({ capacity: 30 }).expect(200);
    await http().put(`/admin/locations/${loc.id}/pools/accessible`).set(auth).send({ capacity: 3 }).expect(200);
    await http().put(`/admin/locations/${loc.id}/zones`).set(auth).send({ zones: [
      { code: "g", label: "Ground", serves: "open", bays: 30, direction: "Left after the barrier." },
      { code: "GA", label: "Ground accessible", serves: "accessible", bays: 3, direction: "By the lobby doors." },
    ] }).expect(200);
    // No open days would read as "always open": refused.
    expect((await http().put(`/admin/locations/${loc.id}/hours`).set(auth).send({ hours: [] }).expect(422)).body.error.code).toBe("NO_OPEN_DAYS");
    await http().put(`/admin/locations/${loc.id}/hours`).set(auth)
      .send({ hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "00:00", closes: "24:00" })) }).expect(200);
    await http().post(`/admin/locations/${loc.id}/tariffs`).set(auth).send({ hourlyRateKobo: "80000", minHours: 1, maxHours: 24 }).expect(201);
    const device = await http().post(`/admin/locations/${loc.id}/devices`).set(auth).send({ label: "Gate phone 1" }).expect(201);
    expect(device.body.enrolmentCode).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);

    const live = await http().post(`/admin/locations/${loc.id}/status`).set(auth).send({ status: "live" }).expect(200);
    expect(live.body).toMatchObject({ status: "live", todayHours: "Open 24 hours", tariff: { hourlyRateKobo: "80000", maxHours: 24 } });

    // The driver's picker shows it at once.
    expect((await http().get("/locations").expect(200)).body.map((l: { slug: string }) => l.slug)).toContain("eko-hotel");
    // The gate's cache carries it.
    const cache = await app.get(PassService).gateCache(loc.id);
    expect(cache.location).toMatchObject({ name: "Eko Hotel public parking", profile: "hotel", status: "live" });
    expect(cache.location.zones.map((z) => z.code)).toEqual(["G", "GA"]);

    // A guest books overnight there: a 24-hour site lets a booking run through midnight.
    const guest = await driverToken(SEED.guests[0].mobile);
    const q = await http().get(`/lots/${loc.id}/availability`).query({ start: "2030-01-01T22:00:00+01:00", hours: 4 })
      .set("Authorization", `Bearer ${guest}`).expect(200);
    expect(q.body).toMatchObject({ paymentPath: "checkout", amountKobo: "320000" });

    // Every change is in the audit trail, newest first.
    const detail = await http().get(`/admin/locations/${loc.id}`).set(auth).expect(200);
    expect(detail.body.readiness).toEqual([]);
    expect(detail.body.audit.map((a: { action: string }) => a.action)).toEqual([
      "location.go_live", "device.create", "tariff.create", "hours.set", "zones.set", "pool.capacity", "pool.capacity", "location.create",
    ]);
    expect(detail.body.audit[0].actor).toContain("Operations Admin");
    await expect(pool.query("DELETE FROM audit_log")).rejects.toThrow(/append-only/);
  });

  it("keeps the rate stored on existing bookings when the rate changes (US-013)", async () => {
    const admin = await adminToken();
    const token = await driverToken(SEED.drivers[0].mobile);
    const before = await http().post("/reservations").set("Authorization", `Bearer ${token}`)
      .send({ lotId: seeded.lotId, vehicleId: seeded.users[0]!.vehicleId, start: TUE_9, hours: 1 }).expect(201);
    await http().post(`/admin/locations/${seeded.lotId}/tariffs`).set("Authorization", `Bearer ${admin}`)
      .send({ hourlyRateKobo: "90000", minHours: 1, maxHours: 12 }).expect(201);
    const after = await http().get(`/reservations/${before.body.id}`).set("Authorization", `Bearer ${token}`).expect(200);
    expect(after.body.rateAppliedKobo).toBe("50000");
    const q = await http().get(`/lots/${seeded.lotId}/availability`).query({ start: "2030-01-02T09:00:00+01:00", hours: 1 })
      .set("Authorization", `Bearer ${token}`).expect(200);
    expect(q.body.rateKobo).toBe("90000");
  });
});

describe("US-023 the hard cap holds through console capacity edits", () => {
  it("refuses a capacity below what is already committed, and says the minimum", async () => {
    const admin = await adminToken();
    const token = await driverToken(SEED.drivers[0].mobile);
    // Two campus bookings at once, plus one later.
    for (const [i, start] of [[0, TUE_9], [1, TUE_9], [0, "2030-01-02T09:00:00+01:00"]] as const) {
      const t = i === 0 ? token : await driverToken(SEED.drivers[1].mobile);
      await http().post("/reservations").set("Authorization", `Bearer ${t}`)
        .send({ lotId: seeded.lotId, vehicleId: seeded.users[i]!.vehicleId, start, hours: 1 }).expect(201);
    }
    const r = await http().put(`/admin/locations/${seeded.lotId}/pools/campus`).set("Authorization", `Bearer ${admin}`).send({ capacity: 1 }).expect(409);
    expect(r.body.error).toMatchObject({ code: "CAPACITY_BELOW_COMMITTED", minimum: 2 });
    await http().put(`/admin/locations/${seeded.lotId}/pools/campus`).set("Authorization", `Bearer ${admin}`).send({ capacity: 2 }).expect(200);
  });

  it("never lets bookings racing a capacity cut exceed the new capacity", async () => {
    // UNILAG's campus ring-fence set to 6, then cut to 3 while eight staff book the same hour.
    const admin = await adminToken();
    const staff: Array<{ token: string; vehicleId: string }> = [];
    for (let i = 0; i < 8; i++) {
      const mobile = `+23481200000${String(i).padStart(2, "0")}`;
      const { rows: [u] } = await pool.query<{ id: string }>(
        `INSERT INTO app_user (mobile_e164, display_name, user_type, campus_identifier, verification_state)
         VALUES ($1, $2, 'staff', $3, 'verified') RETURNING id`, [mobile, `Staff ${i}`, `RACE-${i}`]);
      const { rows: [v] } = await pool.query<{ id: string }>(
        "INSERT INTO vehicle (user_id, plate_display, plate_normalised) VALUES ($1, $2, $2) RETURNING id", [u!.id, `RACE${i}AA`]);
      await pool.query("INSERT INTO wallet_entry (user_id, entry_type, amount_kobo, allocated_kobo, reference, actor) VALUES ($1, 'allocation', 500000, 500000, $2, 'test')", [u!.id, `RACE-${i}`]);
      staff.push({ token: await driverToken(mobile), vehicleId: v!.id });
    }
    await http().put(`/admin/locations/${seeded.lotId}/pools/campus`).set("Authorization", `Bearer ${admin}`).send({ capacity: 6 }).expect(200);

    const cut = http().put(`/admin/locations/${seeded.lotId}/pools/campus`).set("Authorization", `Bearer ${admin}`).send({ capacity: 3 });
    const books = staff.map((g) => http().post("/reservations").set("Authorization", `Bearer ${g.token}`)
      .send({ lotId: seeded.lotId, vehicleId: g.vehicleId, start: TUE_9, hours: 1 }));
    const [cutResult, ...results] = await Promise.all([cut, ...books]);
    expect(results.every((r) => r.status === 201), JSON.stringify(results.map((r) => r.body.error?.code))).toBe(true);

    const { rows: [p] } = await pool.query<{ capacity: number; n: number }>(
      `SELECT cp.capacity, (SELECT count(*)::int FROM reservation r WHERE r.pool_id = cp.id AND r.status = 'confirmed') AS n
         FROM capacity_pool cp WHERE cp.lot_id = $1 AND cp.kind = 'campus'`, [seeded.lotId]);
    // Whichever committed first, the ring-fence never holds more than the capacity that stands; the rest went to the open share.
    expect(p!.n).toBeLessThanOrEqual(p!.capacity);
    if (cutResult.status === 200) expect(p!.capacity).toBe(3);
    else {
      expect(cutResult.body.error.code).toBe("CAPACITY_BELOW_COMMITTED");
      expect(p!.capacity).toBe(6);
    }
  });

  it("makes a capacity cut wait for a booking in flight and count it (deterministic interleaving)", async () => {
    // A booking transaction holds the campus pool lock with three bookings written but not committed.
    const admin = await adminToken();
    const { rows: [cp] } = await pool.query<{ id: string }>("SELECT id FROM capacity_pool WHERE lot_id = $1 AND kind = 'campus'", [seeded.lotId]);
    const { rows: [t] } = await pool.query<{ id: string }>("SELECT id FROM tariff WHERE lot_id = $1", [seeded.lotId]);
    const booking = await pool.connect();
    try {
      await booking.query("BEGIN");
      await booking.query("SELECT 1 FROM capacity_pool WHERE id = $1 FOR UPDATE", [cp!.id]);
      for (const [i, u] of seeded.users.entries()) {
        const { rows: [we] } = await booking.query<{ id: string }>(
          "INSERT INTO wallet_entry (user_id, entry_type, amount_kobo, allocated_kobo, reference) VALUES ($1, 'reservation_debit', -50000, -50000, $2) RETURNING id",
          [u.id, `AV-FLIGHT${i}`]);
        await booking.query(
          `INSERT INTO reservation (reference, user_id, vehicle_id, lot_id, pool_id, time_window, hours, rate_applied_kobo, tariff_id, amount_kobo, wallet_entry_id)
           VALUES ($1, $2, $3, $4, $5, tstzrange($6, $7, '[)'), 1, 50000, $8, 50000, $9)`,
          [`AV-FLIGHT${i}`, u.id, u.vehicleId, seeded.lotId, cp!.id, new Date(TUE_9), new Date(new Date(TUE_9).getTime() + 3_600_000), t!.id, we!.id]);
      }
      const cut = http().put(`/admin/locations/${seeded.lotId}/pools/campus`).set("Authorization", `Bearer ${admin}`).send({ capacity: 2 }).then((r) => r);
      await new Promise((r) => setTimeout(r, 300)); // the cut is now waiting on the pool lock
      await booking.query("COMMIT");
      const r = await cut;
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.error).toMatchObject({ code: "CAPACITY_BELOW_COMMITTED", minimum: 3 });
    } finally {
      booking.release();
    }
    const { rows: [p] } = await pool.query<{ capacity: number }>("SELECT capacity FROM capacity_pool WHERE id = $1", [cp!.id]);
    expect(p!.capacity).toBe(12);
  });
});
