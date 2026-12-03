import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { type CanActivate, type ExecutionContext, HttpStatus, Inject, Injectable, createParamDecorator } from "@nestjs/common";
import { SignJWT, jwtVerify } from "jose";
import type pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { CLOCK, type Clock } from "../common/clock.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";
import { base32, matchTotp, newTotpSecret, otpauthUri } from "./totp.js";

/** A console working session: one shift. */
export const ADMIN_TOKEN_TTL_SECONDS = 8 * 3600;
const ADMIN_ROLES = ["ops_admin", "platform_admin"];
/** Time allowed between the OTP and the authenticator code. */
const MFA_TOKEN_TTL_SECONDS = 10 * 60;
const MFA_MAX_FAILURES = 5;
const MFA_LOCK_MINUTES = 15;

export type AfterOtp =
  | { status: "mfa_required"; mfaToken: string }
  | { status: "mfa_enrolment_required"; mfaToken: string; secret: string; otpauthUri: string };

export interface AdminClaims { staffId: string; name: string; role: string }

@Injectable()
export class AdminAuthService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.totpKey = createHmac("sha256", this.config.passMasterKey).update("admin-totp:").digest();
  }

  private readonly totpKey: Buffer;

  private encrypt(secret: Buffer): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.totpKey, iv);
    const ct = Buffer.concat([c.update(secret), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
  }

  private decrypt(blob: string): Buffer {
    const b = Buffer.from(blob, "base64url");
    const d = createDecipheriv("aes-256-gcm", this.totpKey, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]);
  }

  private now() { return Math.floor(this.clock.now().getTime() / 1000); }

  /**
   * After the mobile OTP: an active operations or platform administrator still needs the
   * authenticator code (NFR-SEC-03). On a first sign-in a new secret is issued to enrol;
   * it only takes effect once a valid code from it is entered.
   */
  async afterOtp(mobileE164: string): Promise<AfterOtp> {
    const { rows: [a] } = await this.pool.query<{ id: string; display_name: string; enrolled: boolean }>(
      "SELECT id, display_name, totp_enrolled_at IS NOT NULL AS enrolled FROM staff_account WHERE mobile_e164 = $1 AND active AND role = ANY($2::staff_role[])",
      [mobileE164, ADMIN_ROLES]);
    if (!a) throw new ApiError(HttpStatus.FORBIDDEN, "NOT_AN_ADMIN", "This number is not an Availo administrator.");
    const now = this.now();
    const mfaToken = await new SignJWT({ typ: "admin_mfa" })
      .setProtectedHeader({ alg: "HS256" }).setSubject(a.id).setIssuedAt(now).setExpirationTime(now + MFA_TOKEN_TTL_SECONDS)
      .sign(this.config.jwtSecret);
    if (a.enrolled) return { status: "mfa_required", mfaToken };
    const secret = newTotpSecret();
    await this.pool.query("UPDATE staff_account SET totp_secret_ciphertext = $2, totp_last_step = NULL WHERE id = $1 AND totp_enrolled_at IS NULL", [a.id, this.encrypt(secret)]);
    return { status: "mfa_enrolment_required", mfaToken, secret: base32(secret), otpauthUri: otpauthUri(secret, mobileE164) };
  }

  /** The authenticator code. Five wrong codes lock the factor for 15 minutes; a code works once. */
  async completeMfa(mfaToken: string, code: string): Promise<{ accessToken: string; expiresIn: number; admin: { id: string; name: string; role: string } }> {
    let staffId: string;
    try {
      const { payload } = await jwtVerify(mfaToken, this.config.jwtSecret, { algorithms: ["HS256"], currentDate: this.clock.now() });
      if (payload.typ !== "admin_mfa" || typeof payload.sub !== "string") throw new Error("wrong type");
      staffId = payload.sub;
    } catch {
      throw new ApiError(HttpStatus.UNAUTHORIZED, "MFA_EXPIRED", "That sign-in has expired. Start again with your mobile number.");
    }
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const { rows: [a] } = await c.query<{ id: string; display_name: string; role: string; secret: string | null; enrolled: boolean; last_step: string | null; failures: number; locked: boolean }>(
        `SELECT id, display_name, role::text, totp_secret_ciphertext AS secret, totp_enrolled_at IS NOT NULL AS enrolled,
                totp_last_step AS last_step, totp_failures AS failures, coalesce(totp_locked_until > $3, false) AS locked
           FROM staff_account WHERE id = $1 AND active AND role = ANY($2::staff_role[]) FOR UPDATE`,
        [staffId, ADMIN_ROLES, this.clock.now()]);
      if (!a || !a.secret) throw new ApiError(HttpStatus.UNAUTHORIZED, "MFA_EXPIRED", "That sign-in has expired. Start again with your mobile number.");
      if (a.locked) throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, "MFA_LOCKED", `Too many wrong codes. Try again in ${MFA_LOCK_MINUTES} minutes.`);
      const step = matchTotp(this.decrypt(a.secret), code.trim(), this.clock.now(), a.last_step === null ? null : Number(a.last_step));
      if (step === null) {
        const failures = a.failures + 1;
        const lock = failures >= MFA_MAX_FAILURES;
        const lockedUntil = lock ? new Date(this.clock.now().getTime() + MFA_LOCK_MINUTES * 60_000) : null;
        await c.query(
          "UPDATE staff_account SET totp_failures = $2, totp_locked_until = coalesce($3, totp_locked_until) WHERE id = $1",
          [a.id, lock ? 0 : failures, lockedUntil]);
        await c.query("COMMIT");
        throw new ApiError(HttpStatus.UNAUTHORIZED, "MFA_INVALID", "That code is not right. Use the current code from your authenticator app.");
      }
      await c.query(
        "UPDATE staff_account SET totp_last_step = $2, totp_failures = 0, totp_locked_until = NULL, totp_enrolled_at = coalesce(totp_enrolled_at, $3) WHERE id = $1",
        [a.id, step, this.clock.now()]);
      if (!a.enrolled) {
        await c.query(
          `INSERT INTO audit_log (actor_id, actor_label, action, entity, entity_id, after)
           VALUES ($1::uuid, $2, 'admin.mfa_enrolled', 'staff_account', $1::text, '{"factor":"totp"}')`,
          [a.id, `${a.display_name} (${a.role})`]);
      }
      await c.query("COMMIT");
      const now = this.now();
      const accessToken = await new SignJWT({ typ: "admin", role: a.role, name: a.display_name, amr: ["otp", "totp"] })
        .setProtectedHeader({ alg: "HS256" }).setSubject(a.id).setIssuedAt(now).setExpirationTime(now + ADMIN_TOKEN_TTL_SECONDS)
        .sign(this.config.jwtSecret);
      return { accessToken, expiresIn: ADMIN_TOKEN_TTL_SECONDS, admin: { id: a.id, name: a.display_name, role: a.role } };
    } catch (err) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  async verify(token: string): Promise<AdminClaims> {
    try {
      const { payload } = await jwtVerify(token, this.config.jwtSecret, { algorithms: ["HS256"], currentDate: this.clock.now() });
      if (payload.typ !== "admin" || typeof payload.sub !== "string") throw new Error("wrong type");
      // Only tokens issued after the second factor open the console.
      if (!Array.isArray(payload.amr) || !payload.amr.includes("totp")) throw new Error("no second factor");
      // Re-checked every call: a deactivated administrator loses access at once, not when the token expires.
      const { rowCount } = await this.pool.query("SELECT 1 FROM staff_account WHERE id = $1 AND active AND role = ANY($2::staff_role[])", [payload.sub, ADMIN_ROLES]);
      if (!rowCount) throw new Error("inactive");
      return { staffId: payload.sub, name: String(payload.name), role: String(payload.role) };
    } catch {
      throw new ApiError(HttpStatus.UNAUTHORIZED, "UNAUTHENTICATED", "Sign in to the console again.");
    }
  }
}

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(AdminAuthService) private readonly auth: AdminAuthService) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; admin?: AdminClaims }>();
    const header = req.headers.authorization ?? "";
    req.admin = await this.auth.verify(header.startsWith("Bearer ") ? header.slice(7) : "");
    return true;
  }
}

export const CurrentAdmin = createParamDecorator((_: unknown, ctx: ExecutionContext): AdminClaims =>
  ctx.switchToHttp().getRequest<{ admin: AdminClaims }>().admin);
