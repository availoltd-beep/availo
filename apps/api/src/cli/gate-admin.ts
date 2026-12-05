/**
 * Staff and gate administration from the command line (the console does all of this too).
 *
 *   pnpm gate:admin admin login-link <mobile|username> [new-username]
 *       → gives the account a username if it has none (or new-username), and prints a one-time
 *         link (24 hours) to choose a password. Use it for the first administrator.
 *   pnpm gate:admin admin mfa-reset <mobile|username> "<reason>"   → enrol the authenticator again
 *   pnpm gate:admin attendant add <lotId> <username> "<name>"      → prints a generated password once
 *   pnpm gate:admin device add <lotId> "<label>"                   → prints a one-time enrolment code
 *   pnpm gate:admin device revoke <deviceId> "<reason>"
 */
import { randomInt } from "node:crypto";
import pg from "pg";
import { normaliseNigerianMobile } from "@availo/shared";
import { AccountsService } from "../admin/accounts.service.js";
import { normaliseUsername } from "../auth/password.js";
import { loadConfig } from "../config.js";
import { systemClock } from "../common/clock.js";
import { GateAuthService } from "../gate/gate-auth.service.js";

const [area, action, ...args] = process.argv.slice(2);
const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl });
const boot = Date.now();
const clock = config.clockStart ? { now: () => new Date(config.clockStart!.getTime() + (Date.now() - boot)) } : systemClock;
const gate = new GateAuthService(config, pool, clock);
const accounts = new AccountsService(pool, clock, config);
const actorLabel = `cli:${process.env.USER ?? process.env.USERNAME ?? "unknown"}`;
const actor = { id: null, label: actorLabel };

/** A console account found by mobile number or username. */
async function findAdmin(who: string): Promise<{ id: string; username: string | null }> {
  const m = normaliseNigerianMobile(who);
  const { rows: [a] } = await pool.query<{ id: string; username: string | null }>(
    `SELECT id, username FROM staff_account WHERE role IN ('ops_admin', 'platform_admin') AND (${m.ok ? "mobile_e164 = $1" : "username = $1"})`,
    [m.ok ? m.e164 : normaliseUsername(who)]);
  if (!a) throw new Error(`No console account matches ${who}.`);
  return a;
}

const WORDS = ["amber", "bay", "gate", "lagos", "navy", "pass", "zone", "lot", "kerb", "lane", "ramp", "space"];
const generated = () => `${WORDS[randomInt(0, WORDS.length)]}-${WORDS[randomInt(0, WORDS.length)]}-${randomInt(1000, 10000)}-${WORDS[randomInt(0, WORDS.length)]}`;

try {
  if (area === "admin" && action === "login-link" && (args.length === 1 || args.length === 2)) {
    const a = await findAdmin(args[0]!);
    if (args[1] || !a.username) {
      if (!args[1]) throw new Error("This account has no username yet. Add one: gate:admin admin login-link <mobile> <new-username>");
      await accounts.setUsername(a.id, args[1]);
    }
    const r = await accounts.createResetLink(actor, a.id);
    console.log(`Username: ${r.username}\nChoose a password here (one use, until ${r.expiresAt}):\n${r.link}`);
  } else if (area === "admin" && action === "mfa-reset" && args.length === 2) {
    const a = await findAdmin(args[0]!);
    await accounts.resetAuthenticator({ id: null, label: `${actorLabel}: ${args[1]}` }, a.id);
    console.log("Authenticator cleared. The administrator sets up a new one at their next sign-in.");
  } else if (area === "attendant" && action === "add" && args.length === 3) {
    const password = generated();
    const id = await accounts.createAttendant(actor, args[0]!, { username: args[1]!, name: args[2]!, password });
    console.log(`Attendant ${id} created.\nUsername: ${normaliseUsername(args[1]!)}\nPassword (shown once): ${password}`);
  } else if (area === "device" && action === "add" && args.length === 2) {
    const d = await gate.createDevice({ lotId: args[0]!, label: args[1]!, createdBy: actorLabel });
    console.log(`Device ${d.deviceId}\nEnrolment code (one use, 24 hours): ${d.enrolmentCode}`);
  } else if (area === "device" && action === "revoke" && args.length === 2) {
    await gate.revokeDevice(args[0]!, args[1]!);
    console.log("Revoked. The device purges its cache on next contact.");
  } else {
    console.error([
      "Usage:",
      "  gate:admin admin login-link <mobile|username> [new-username]",
      '  gate:admin admin mfa-reset <mobile|username> "<reason>"',
      '  gate:admin attendant add <lotId> <username> "<name>"',
      '  gate:admin device add <lotId> "<label>"',
      '  gate:admin device revoke <deviceId> "<reason>"',
    ].join("\n"));
    process.exitCode = 2;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
