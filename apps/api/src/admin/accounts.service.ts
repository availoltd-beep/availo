import { createHash, createHmac, randomBytes } from "node:crypto";
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import type pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { CLOCK, type Clock } from "../common/clock.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";
import { hashPassword, normaliseUsername, passwordProblem, USERNAME_RE } from "../auth/password.js";

/** A reset link works for one day and once. */
export const RESET_TTL_HOURS = 24;
/** Console sign-up requests per sender per hour; the form is public. */
const REGISTRATIONS_PER_SOURCE_PER_HOUR = 3;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export interface Actor { id: string | null; label: string }
export type ConsoleRole = "ops_admin" | "platform_admin";

function badField(path: string, message: string): never {
  throw new ApiError(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Some fields need correcting.", { fields: [{ path, message }] });
}

/**
 * Staff accounts that sign in with a username and password: console administrators, who can
 * ask for an account and wait for approval, and gate attendants, whom an administrator sets up.
 */
@Injectable()
export class AccountsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private checkUsername(raw: string): string {
    const u = normaliseUsername(raw);
    if (!USERNAME_RE.test(u)) badField("username", "Use 3–40 letters, numbers, dots, dashes or underscores, starting with a letter or number.");
    return u;
  }

  private async checkNewPassword(password: string, username: string, field = "password") {
    const problem = passwordProblem(password, username);
    if (problem) badField(field, problem);
  }

  private async audit(c: pg.ClientBase | pg.Pool, actor: Actor, action: string, staffId: string, after: Record<string, unknown> = {}) {
    await c.query("INSERT INTO audit_log (actor_id, actor_label, action, entity, entity_id, after) VALUES ($1, $2, $3, 'staff_account', $4, $5)",
      [actor.id, actor.label, action, staffId, JSON.stringify(after)]);
  }

  private async usernameFree(username: string) {
    const { rowCount } = await this.pool.query("SELECT 1 FROM staff_account WHERE username = $1", [username]);
    if (rowCount) throw new ApiError(HttpStatus.CONFLICT, "USERNAME_TAKEN", "That username is taken. Choose another.", { fields: [{ path: "username", message: "That username is taken. Choose another." }] });
  }

  // ——— Console sign-up ———

  async register(input: { name: string; username: string; email: string | null; password: string }, source: string): Promise<{ status: "pending" }> {
    const username = this.checkUsername(input.username);
    await this.checkNewPassword(input.password, username);
    const sourceHash = createHmac("sha256", this.config.otpPepper).update(`register:${source}`).digest("hex");
    const { rows: [n] } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM staff_account WHERE registration_source = $1 AND created_at > $2",
      [sourceHash, new Date(this.clock.now().getTime() - 3600_000)]);
    if ((n?.n ?? 0) >= REGISTRATIONS_PER_SOURCE_PER_HOUR) throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, "TOO_MANY_REGISTRATIONS", "Several accounts have been requested from here already. Try again in an hour.");
    await this.usernameFree(username);
    const hash = await hashPassword(input.password);
    const { rows: [r] } = await this.pool.query<{ id: string }>(
      `INSERT INTO staff_account (username, display_name, email, role, requested_role, active, pending, password_hash, password_set_at, registration_source, created_by, created_at)
       VALUES ($1, $2, $3, 'ops_admin', 'ops_admin', false, true, $4, $5, $6, 'self-registration', $5) RETURNING id`,
      [username, input.name, input.email, hash, this.clock.now(), sourceHash]);
    await this.audit(this.pool, { id: null, label: `${input.name} (sign-up)` }, "account.requested", r!.id, { username });
    return { status: "pending" };
  }

  // ——— Platform administrators manage console accounts ———

  async listConsole() {
    const { rows } = await this.pool.query(
      `SELECT s.id, s.username, s.display_name AS name, s.email, s.role::text AS role, s.active, s.pending,
              s.created_at AS "createdAt", s.last_login_at AS "lastLoginAt", s.totp_enrolled_at IS NOT NULL AS "authenticator",
              s.password_hash IS NOT NULL AS "hasPassword", s.decided_at AS "decidedAt", d.display_name AS "decidedBy",
              CASE WHEN s.pending THEN 'pending' WHEN s.active THEN 'active' ELSE 'off' END AS status
         FROM staff_account s LEFT JOIN staff_account d ON d.id = s.decided_by
        WHERE s.role IN ('ops_admin', 'platform_admin')
        ORDER BY s.pending DESC, s.active DESC, s.display_name`);
    return rows;
  }

  private async decide(actor: Actor, id: string, change: { active: boolean; role?: ConsoleRole }, action: string, expectPending: boolean) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const { rows: [s] } = await c.query<{ pending: boolean; active: boolean; username: string | null }>(
        "SELECT pending, active, username FROM staff_account WHERE id = $1 AND role IN ('ops_admin', 'platform_admin') FOR UPDATE", [id]);
      if (!s) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such console account.");
      if (expectPending && !s.pending) throw new ApiError(HttpStatus.CONFLICT, "NOT_PENDING", "That account has already been decided.");
      if (id === actor.id && !change.active) throw new ApiError(HttpStatus.CONFLICT, "NOT_YOURSELF", "You can't switch off your own account.");
      if (!change.active) await this.keepOnePlatformAdmin(c, id);
      await c.query(
        `UPDATE staff_account SET active = $2, pending = false, role = coalesce($3::staff_role, role), decided_at = $4, decided_by = $5 WHERE id = $1`,
        [id, change.active, change.role ?? null, this.clock.now(), actor.id]);
      await this.audit(c, actor, action, id, { username: s.username, ...(change.role ? { role: change.role } : {}) });
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  }

  private async keepOnePlatformAdmin(c: pg.ClientBase, losing: string) {
    const { rows: [r] } = await c.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM staff_account WHERE role = 'platform_admin' AND active AND id <> $1", [losing]);
    const { rows: [me] } = await c.query<{ role: string }>("SELECT role::text FROM staff_account WHERE id = $1", [losing]);
    if (me?.role === "platform_admin" && (r?.n ?? 0) === 0) throw new ApiError(HttpStatus.CONFLICT, "LAST_PLATFORM_ADMIN", "This is the only active platform administrator. Approve another first.");
  }

  approve(actor: Actor, id: string, role: ConsoleRole) { return this.decide(actor, id, { active: true, role }, "account.approved", true); }
  reject(actor: Actor, id: string) { return this.decide(actor, id, { active: false }, "account.rejected", true); }
  deactivate(actor: Actor, id: string) { return this.decide(actor, id, { active: false }, "account.deactivated", false); }
  reactivate(actor: Actor, id: string) { return this.decide(actor, id, { active: true }, "account.reactivated", false); }

  async setRole(actor: Actor, id: string, role: ConsoleRole) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      if (role === "ops_admin") await this.keepOnePlatformAdmin(c, id);
      const { rowCount } = await c.query("UPDATE staff_account SET role = $2 WHERE id = $1 AND role IN ('ops_admin', 'platform_admin') AND NOT pending", [id, role]);
      if (!rowCount) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such console account.");
      await this.audit(c, actor, "account.role", id, { role });
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  }

  /** A one-time link for the person to choose a new password, valid for a day. Earlier links stop working. */
  async createResetLink(actor: Actor, id: string): Promise<{ link: string; expiresAt: string; username: string }> {
    const { rows: [s] } = await this.pool.query<{ username: string | null }>(
      "SELECT username FROM staff_account WHERE id = $1 AND role IN ('ops_admin', 'platform_admin') AND NOT pending", [id]);
    if (!s) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such console account.");
    if (!s.username) throw new ApiError(HttpStatus.CONFLICT, "NO_USERNAME", "This account has no username yet. Set one with the command line tool first.");
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(this.clock.now().getTime() + RESET_TTL_HOURS * 3600_000);
    await this.pool.query("UPDATE staff_password_reset SET used_at = $2 WHERE staff_id = $1 AND used_at IS NULL", [id, this.clock.now()]);
    await this.pool.query("INSERT INTO staff_password_reset (staff_id, token_hash, expires_at, created_by, created_label) VALUES ($1, $2, $3, $4, $5)",
      [id, sha256(token), expiresAt, actor.id, actor.label]);
    await this.audit(this.pool, actor, "account.reset_link", id, { username: s.username });
    return { link: `${this.config.consoleBaseUrl}/reset?token=${token}`, expiresAt: expiresAt.toISOString(), username: s.username };
  }

  private async liveReset(c: pg.ClientBase | pg.Pool, token: string, lock = false) {
    const { rows: [r] } = await c.query<{ id: string; staff_id: string; username: string; display_name: string }>(
      `SELECT r.id, r.staff_id, s.username, s.display_name FROM staff_password_reset r JOIN staff_account s ON s.id = r.staff_id
        WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > $2 AND NOT s.pending ${lock ? "FOR UPDATE OF r" : ""}`,
      [sha256(token), this.clock.now()]);
    if (!r) throw new ApiError(HttpStatus.GONE, "RESET_LINK_INVALID", "This reset link has expired or has already been used. Ask a platform administrator for a new one.");
    return r;
  }

  async describeReset(token: string) {
    const r = await this.liveReset(this.pool, token);
    return { username: r.username, name: r.display_name };
  }

  async completeReset(token: string, password: string) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const r = await this.liveReset(c, token, true);
      await this.checkNewPassword(password, r.username);
      await c.query("UPDATE staff_account SET password_hash = $2, password_set_at = $3, failed_logins = 0, login_locked_until = NULL WHERE id = $1",
        [r.staff_id, await hashPassword(password), this.clock.now()]);
      await c.query("UPDATE staff_password_reset SET used_at = $2 WHERE id = $1", [r.id, this.clock.now()]);
      await this.audit(c, { id: r.staff_id, label: r.display_name }, "account.password_reset", r.staff_id);
      await c.query("COMMIT");
      return { username: r.username };
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  }

  async resetAuthenticator(actor: Actor, id: string) {
    const { rowCount } = await this.pool.query(
      `UPDATE staff_account SET totp_secret_ciphertext = NULL, totp_enrolled_at = NULL, totp_last_step = NULL, totp_failures = 0, totp_locked_until = NULL
        WHERE id = $1 AND role IN ('ops_admin', 'platform_admin')`, [id]);
    if (!rowCount) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such console account.");
    await this.audit(this.pool, actor, "admin.mfa_reset", id);
  }

  /** Command line: give an existing account (such as the first administrator, created by mobile) a username. */
  async setUsername(id: string, raw: string) {
    const username = this.checkUsername(raw);
    const { rows: [cur] } = await this.pool.query<{ username: string | null }>("SELECT username FROM staff_account WHERE id = $1", [id]);
    if (cur?.username !== username) await this.usernameFree(username);
    await this.pool.query("UPDATE staff_account SET username = $2 WHERE id = $1", [id, username]);
    return username;
  }

  // ——— Attendants: set up by an administrator for one location ———

  async createAttendant(actor: Actor, lotId: string, input: { name: string; username: string; password: string }): Promise<string> {
    const username = this.checkUsername(input.username);
    await this.checkNewPassword(input.password, username);
    await this.usernameFree(username);
    const { rows: [r] } = await this.pool.query<{ id: string }>(
      `INSERT INTO staff_account (username, display_name, role, lot_id, password_hash, password_set_at, created_by)
       VALUES ($1, $2, 'attendant', $3, $4, $5, $6) RETURNING id`,
      [username, input.name, lotId, await hashPassword(input.password), this.clock.now(), actor.label]);
    return r!.id;
  }

  private async attendant(id: string) {
    const { rows: [a] } = await this.pool.query<{ id: string; lot_id: string; username: string | null; display_name: string }>(
      "SELECT id, lot_id, username, display_name FROM staff_account WHERE id = $1 AND role = 'attendant'", [id]);
    if (!a) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such attendant.");
    return a;
  }

  async setAttendantPassword(actor: Actor, id: string, password: string, username?: string) {
    const a = await this.attendant(id);
    let name = a.username;
    if (username !== undefined) {
      name = this.checkUsername(username);
      if (name !== a.username) await this.usernameFree(name);
    }
    if (!name) badField("username", "Give this attendant a username.");
    await this.checkNewPassword(password, name);
    await this.pool.query("UPDATE staff_account SET username = $2, password_hash = $3, password_set_at = $4, failed_logins = 0, login_locked_until = NULL WHERE id = $1",
      [id, name, await hashPassword(password), this.clock.now()]);
    return a.lot_id;
  }

  async setAttendantActive(id: string, active: boolean) {
    const a = await this.attendant(id);
    await this.pool.query("UPDATE staff_account SET active = $2 WHERE id = $1", [id, active]);
    return a.lot_id;
  }
}
