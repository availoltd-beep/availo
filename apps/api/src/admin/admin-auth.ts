import { type CanActivate, type ExecutionContext, HttpStatus, Inject, Injectable, createParamDecorator } from "@nestjs/common";
import { SignJWT, jwtVerify } from "jose";
import type pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { CLOCK, type Clock } from "../common/clock.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";

/** A console working session: one shift. */
export const ADMIN_TOKEN_TTL_SECONDS = 8 * 3600;
const ADMIN_ROLES = ["ops_admin", "platform_admin"];

export interface AdminClaims { staffId: string; name: string; role: string }

@Injectable()
export class AdminAuthService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** After OTP: an active operations or platform administrator. TOTP MFA is required before pilot go-live (handover §5). */
  async signIn(mobileE164: string): Promise<{ accessToken: string; expiresIn: number; admin: { id: string; name: string; role: string } }> {
    const { rows: [a] } = await this.pool.query<{ id: string; display_name: string; role: string }>(
      "SELECT id, display_name, role::text FROM staff_account WHERE mobile_e164 = $1 AND active AND role = ANY($2::staff_role[])", [mobileE164, ADMIN_ROLES]);
    if (!a) throw new ApiError(HttpStatus.FORBIDDEN, "NOT_AN_ADMIN", "This number is not an Availo administrator.");
    const now = Math.floor(this.clock.now().getTime() / 1000);
    const accessToken = await new SignJWT({ typ: "admin", role: a.role, name: a.display_name })
      .setProtectedHeader({ alg: "HS256" }).setSubject(a.id).setIssuedAt(now).setExpirationTime(now + ADMIN_TOKEN_TTL_SECONDS)
      .sign(this.config.jwtSecret);
    return { accessToken, expiresIn: ADMIN_TOKEN_TTL_SECONDS, admin: { id: a.id, name: a.display_name, role: a.role } };
  }

  async verify(token: string): Promise<AdminClaims> {
    try {
      const { payload } = await jwtVerify(token, this.config.jwtSecret, { algorithms: ["HS256"], currentDate: this.clock.now() });
      if (payload.typ !== "admin" || typeof payload.sub !== "string") throw new Error("wrong type");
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
