/** Go-live handover §4 item 9: production starts with SCIAN as a draft and one administrator. */
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../src/migrate.js";
import { seedProduction } from "../src/seed-production.js";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/availo_test";
const pool = new pg.Pool({ connectionString: DATABASE_URL });

beforeEach(async () => {
  const c = await pool.connect();
  try { await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;"); await migrate(c); } finally { c.release(); }
});
afterAll(async () => { await pool.end(); });

describe("seedProduction", () => {
  it("creates SCIAN as a draft with its pools, zones, hours and tariff, one platform administrator, and no drivers", async () => {
    const c = await pool.connect();
    try {
      const r = await seedProduction(c, { mobile: "0803 123 4567", name: "Ade" });
      const { rows: lots } = await c.query("SELECT slug, status, total_bays FROM lot");
      expect(lots).toEqual([{ slug: "scian", status: "draft", total_bays: 20 }]);
      const n = async (sql: string) => Number((await c.query(sql)).rows[0].n);
      expect(await n("SELECT count(*) AS n FROM capacity_pool")).toBe(2);
      expect(await n("SELECT count(*) AS n FROM zone")).toBe(3);
      expect(await n("SELECT count(*) AS n FROM opening_hours")).toBe(6);
      expect(await n("SELECT count(*) AS n FROM tariff")).toBe(1);
      expect(await n("SELECT count(*) AS n FROM app_user")).toBe(0);
      expect(await n("SELECT count(*) AS n FROM wallet_entry")).toBe(0);
      const { rows: [a] } = await c.query("SELECT id, mobile_e164, role::text, totp_enrolled_at FROM staff_account");
      expect(a).toMatchObject({ id: r.adminId, mobile_e164: "+2348031234567", role: "platform_admin", totp_enrolled_at: null });
    } finally { c.release(); }
  });

  it("refuses a second run, and a bad mobile number", async () => {
    const c = await pool.connect();
    try {
      await expect(seedProduction(c, { mobile: "12345", name: "Ade" })).rejects.toThrow(/Nigerian mobile/);
      await seedProduction(c, { mobile: "08031234567", name: "Ade" });
      await expect(seedProduction(c, { mobile: "08031234567", name: "Ade" })).rejects.toThrow(/Refusing/);
    } finally { c.release(); }
  });
});
