/**
 * Gate administration until the operations console exists (sprint 6).
 *
 *   pnpm gate:admin attendant add <lotId> <mobile> "<name>"
 *   pnpm gate:admin device add <lotId> "<label>"        → prints a one-time enrolment code
 *   pnpm gate:admin device revoke <deviceId> "<reason>"
 *   pnpm gate:admin admin mfa-reset <mobile> "<reason>"   → the administrator enrols again at next sign-in
 */
import pg from "pg";
import { loadConfig } from "../config.js";
import { systemClock } from "../common/clock.js";
import { GateAuthService } from "../gate/gate-auth.service.js";
import { normaliseNigerianMobile } from "@availo/shared";

const [area, action, ...args] = process.argv.slice(2);
const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl });
const boot = Date.now();
const clock = config.clockStart ? { now: () => new Date(config.clockStart!.getTime() + (Date.now() - boot)) } : systemClock;
const gate = new GateAuthService(config, pool, clock);
const actor = `cli:${process.env.USER ?? process.env.USERNAME ?? "unknown"}`;

try {
  if (area === "attendant" && action === "add" && args.length === 3) {
    const id = await gate.createAttendant({ lotId: args[0]!, mobile: args[1]!, name: args[2]!, createdBy: actor });
    console.log(`Attendant ${id} created.`);
  } else if (area === "device" && action === "add" && args.length === 2) {
    const d = await gate.createDevice({ lotId: args[0]!, label: args[1]!, createdBy: actor });
    console.log(`Device ${d.deviceId}\nEnrolment code (one use, 24 hours): ${d.enrolmentCode}`);
  } else if (area === "device" && action === "revoke" && args.length === 2) {
    await gate.revokeDevice(args[0]!, args[1]!);
    console.log("Revoked. The device purges its cache on next contact.");
  } else if (area === "admin" && action === "mfa-reset" && args.length === 2) {
    // A lost phone: clears the authenticator so the administrator enrols again. Audited.
    const n = normaliseNigerianMobile(args[0]!);
    if (!n.ok) throw new Error("Enter a Nigerian mobile number.");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const { rows: [a] } = await c.query<{ id: string }>(
        `UPDATE staff_account SET totp_secret_ciphertext = NULL, totp_enrolled_at = NULL, totp_last_step = NULL, totp_failures = 0, totp_locked_until = NULL
          WHERE mobile_e164 = $1 AND role IN ('ops_admin', 'platform_admin') RETURNING id`, [n.e164]);
      if (!a) throw new Error("No administrator has that number.");
      await c.query(
        `INSERT INTO audit_log (actor_id, actor_label, action, entity, entity_id, after)
         VALUES (NULL, $1, 'admin.mfa_reset', 'staff_account', $2, jsonb_build_object('reason', $3::text))`, [actor, a.id, args[1]!]);
      await c.query("COMMIT");
      console.log("Authenticator cleared. The administrator sets up a new one at their next sign-in.");
    } catch (err) { await c.query("ROLLBACK"); throw err; } finally { c.release(); }
  } else {
    console.error('Usage:\n  gate:admin attendant add <lotId> <mobile> "<name>"\n  gate:admin device add <lotId> "<label>"\n  gate:admin device revoke <deviceId> "<reason>"\n  gate:admin admin mfa-reset <mobile> "<reason>"');
    process.exitCode = 2;
  }
} finally {
  await pool.end();
}
