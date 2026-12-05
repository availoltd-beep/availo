/**
 * Production seed (go-live handover §4 item 9): SCIAN only, as a draft, and the first
 * administrator. No drivers, wallets or test data. Hours, bays, zones and the rate are the
 * placeholders in SEED and are set for real in the console before SCIAN goes live; gate
 * devices and attendants are added there too.
 *
 *   ADMIN_USERNAME=… ADMIN_NAME="…" [ADMIN_MOBILE=080…] tsx packages/db/src/seed-production.ts
 *
 * The administrator has no password yet: run `gate:admin admin login-link <username>` for a
 * one-time link to choose one.
 *
 * Refuses to run on a database that already has a location or an administrator.
 */
import pg from "pg";
import { pathToFileURL } from "node:url";
import { normaliseNigerianMobile } from "@availo/shared";
import { insertLocation, SEED } from "./seed.js";

export async function seedProduction(client: pg.ClientBase, admin: { mobile?: string | undefined; username?: string | undefined; name: string }): Promise<{ scianId: string; adminId: string }> {
  const n = admin.mobile ? normaliseNigerianMobile(admin.mobile) : null;
  if (n && !n.ok) throw new Error("ADMIN_MOBILE must be a Nigerian mobile number.");
  const username = admin.username?.trim().toLowerCase() || null;
  if (username && !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) throw new Error("ADMIN_USERNAME: use 3–40 letters, numbers, dots, dashes or underscores.");
  if (!username && !n) throw new Error("Set ADMIN_USERNAME (and optionally ADMIN_MOBILE).");
  if (!admin.name.trim()) throw new Error("ADMIN_NAME must be set.");
  const { rowCount: lots } = await client.query("SELECT 1 FROM lot LIMIT 1");
  const { rowCount: admins } = await client.query("SELECT 1 FROM staff_account WHERE role IN ('ops_admin', 'platform_admin') LIMIT 1");
  if (lots || admins) throw new Error("Refusing to seed: this database already has a location or an administrator.");
  await client.query("BEGIN");
  try {
    const scianId = await insertLocation(client, SEED.locations.scian, "draft");
    const { rows: [a] } = await client.query<{ id: string }>(
      "INSERT INTO staff_account (mobile_e164, username, display_name, role, created_by) VALUES ($1, $2, $3, 'platform_admin', 'seed-production') RETURNING id",
      [n?.ok ? n.e164 : null, username, admin.name.trim()]);
    await client.query("COMMIT");
    return { scianId, adminId: a!.id };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const r = await seedProduction(client, { mobile: process.env.ADMIN_MOBILE, username: process.env.ADMIN_USERNAME, name: process.env.ADMIN_NAME ?? "" });
    console.log(`Seeded SCIAN as a draft (${r.scianId}) and the first administrator. Next: gate:admin admin login-link ${process.env.ADMIN_USERNAME ?? process.env.ADMIN_MOBILE} for a link to choose a password.`);
  } finally {
    await client.end();
  }
}
