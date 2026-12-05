import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import type pg from "pg";
import { z } from "zod";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";
import { validate } from "../common/validate.js";
import { GateAuthService } from "../gate/gate-auth.service.js";
import { LocationsService, type Actor } from "../locations/locations.service.js";
import { AccountsService } from "./accounts.service.js";
import { AdminAuthService, AdminGuard, CurrentAdmin, type AdminClaims } from "./admin-auth.js";

const Text = (max = 200) => z.string().trim().min(1).max(max);
const OptText = (max = 500) => z.string().trim().max(max).transform((s) => (s === "" ? null : s)).nullable().optional();
const PoolKind = z.enum(["campus", "open", "accessible"]);
const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Use HH:MM, e.g. 07:00 or 24:00.");
const Kobo = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));

const actor = (a: AdminClaims): Actor => ({ id: a.staffId, label: `${a.name} (${a.role})` });

/** Where a request came from, for rate limiting a public form; only a keyed hash is kept. */
function sourceOf(req: Request): string {
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf) return cf;
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff) return xff.split(",")[0]!.trim();
  return req.ip ?? "unknown";
}

const Password = z.string().min(1, "Enter a password.").max(200);

/**
 * Console sign-in: username and password, then an authenticator code (NFR-SEC-03). Anyone may
 * ask for an account; it waits for a platform administrator. Forgotten passwords are reset with
 * a one-time link a platform administrator issues.
 */
@Controller("admin/auth")
export class AdminAuthController {
  constructor(
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
  ) {}

  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: unknown) {
    const b = validate(z.object({ username: z.string().trim().min(1, "Enter your username.").max(60), password: Password }), body);
    return this.auth.login(b.username, b.password);
  }

  @Post("register")
  @HttpCode(HttpStatus.CREATED)
  async register(@Body() body: unknown, @Req() req: Request) {
    const b = validate(z.object({
      name: Text(80),
      username: z.string().trim().min(1, "Choose a username.").max(60),
      email: z.string().trim().max(200).optional().transform((v) => (v ? v : null))
        .refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Enter an email address like name@example.com, or leave it empty."),
      password: Password,
    }), body);
    return this.accounts.register(b, sourceOf(req));
  }

  @Get("reset/:token")
  describeReset(@Param("token") token: string) { return this.accounts.describeReset(token); }

  @Post("reset")
  @HttpCode(HttpStatus.OK)
  async reset(@Body() body: unknown) {
    const b = validate(z.object({ token: z.string().min(20).max(100), password: Password }), body);
    return this.accounts.completeReset(b.token, b.password);
  }

  /** Second factor (NFR-SEC-03): the code from the administrator's authenticator app. */
  @Post("mfa")
  @HttpCode(HttpStatus.OK)
  async mfa(@Body() body: unknown) {
    const b = validate(z.object({ mfaToken: z.string().min(1), code: z.string().regex(/^\s*\d{6}\s*$/, "Enter the 6-digit code.") }), body);
    return this.auth.completeMfa(b.mfaToken, b.code);
  }
}

/** US-139: the console's Locations module. Every write is audited by the service. */
@Controller("admin")
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    @Inject(LocationsService) private readonly locations: LocationsService,
    @Inject(GateAuthService) private readonly gate: GateAuthService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
  ) {}

  // ——— Console accounts: platform administrators only ———

  private platformOnly(a: AdminClaims) {
    if (a.role !== "platform_admin") throw new ApiError(HttpStatus.FORBIDDEN, "PLATFORM_ADMIN_ONLY", "Only a platform administrator can manage console accounts.");
  }

  @Get("accounts")
  listAccounts(@CurrentAdmin() a: AdminClaims) { this.platformOnly(a); return this.accounts.listConsole(); }

  @Post("accounts/:id/approve")
  @HttpCode(HttpStatus.OK)
  async approve(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    this.platformOnly(a);
    const b = validate(z.object({ role: z.enum(["ops_admin", "platform_admin"]) }), body);
    await this.accounts.approve(actor(a), id, b.role);
    return this.accounts.listConsole();
  }

  @Post("accounts/:id/:action")
  @HttpCode(HttpStatus.OK)
  async accountAction(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Param("action") action: string, @Body() body: unknown) {
    this.platformOnly(a);
    switch (action) {
      case "reject": await this.accounts.reject(actor(a), id); break;
      case "deactivate": await this.accounts.deactivate(actor(a), id); break;
      case "reactivate": await this.accounts.reactivate(actor(a), id); break;
      case "role": await this.accounts.setRole(actor(a), id, validate(z.object({ role: z.enum(["ops_admin", "platform_admin"]) }), body).role); break;
      case "reset-authenticator": await this.accounts.resetAuthenticator(actor(a), id); break;
      case "reset-link": return this.accounts.createResetLink(actor(a), id);
      default: throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such action.");
    }
    return this.accounts.listConsole();
  }

  @Get("me")
  me(@CurrentAdmin() a: AdminClaims) {
    return { id: a.staffId, name: a.name, role: a.role };
  }

  @Get("profiles")
  async profiles() {
    const { rows } = await this.pool.query<{ code: string; label: string; allowed: string[]; accepted: string[]; wallet: string[] }>(
      "SELECT code, label, allowed_pools::text[] AS allowed, accepted_user_types::text[] AS accepted, wallet_user_types::text[] AS wallet FROM location_profile ORDER BY label");
    return rows.map((r) => ({ code: r.code, label: r.label, allowedPools: r.allowed, acceptedUserTypes: r.accepted, walletUserTypes: r.wallet }));
  }

  @Get("locations")
  async list() {
    const all = await this.locations.list({ includeDrafts: true });
    const { rows } = await this.pool.query<{ lot_id: string; devices: number; attendants: number; today: number }>(
      `SELECT l.id AS lot_id,
              (SELECT count(*)::int FROM gate_device d WHERE d.lot_id = l.id AND d.revoked_at IS NULL) AS devices,
              (SELECT count(*)::int FROM staff_account s WHERE s.lot_id = l.id AND s.role = 'attendant' AND s.active) AS attendants,
              (SELECT count(*)::int FROM reservation r WHERE r.lot_id = l.id AND r.status = 'confirmed'
                 AND (lower(r.time_window) AT TIME ZONE 'Africa/Lagos')::date = (now() AT TIME ZONE 'Africa/Lagos')::date) AS today
         FROM lot l`);
    const counts = new Map(rows.map((r) => [r.lot_id, r]));
    return all.map((l) => ({ ...l, devices: counts.get(l.id)?.devices ?? 0, attendants: counts.get(l.id)?.attendants ?? 0, bookingsToday: counts.get(l.id)?.today ?? 0 }));
  }

  @Post("locations")
  async create(@CurrentAdmin() a: AdminClaims, @Body() body: unknown) {
    const b = validate(z.object({
      propertyName: Text(), propertyKind: z.enum(["private_property", "university", "hotel", "business", "estate"]),
      name: Text(), slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "Use lower-case letters, digits and hyphens."),
      profile: Text(40), area: OptText(), address: OptText(), building: OptText(), gateDirections: OptText(),
    }), body);
    return this.locations.create(actor(a), b);
  }

  @Get("locations/:id")
  async get(@Param("id", ParseUUIDPipe) id: string) {
    const [location, readiness, devices, attendants, audit] = await Promise.all([
      this.locations.get(id, { includeDrafts: true }), this.locations.readiness(id), this.devices(id), this.attendants(id), this.locations.auditTrail(id),
    ]);
    return { ...location, readiness, devices, attendants, audit };
  }

  @Patch("locations/:id")
  async update(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({
      name: Text().optional(), area: OptText(), address: OptText(), building: OptText(), gateDirections: OptText(), entrancePhotoUrl: OptText(),
      gpsLat: z.number().min(-90).max(90).nullable().optional(), gpsLng: z.number().min(-180).max(180).nullable().optional(),
      earlyEntryMinutes: z.number().int().min(0).max(120).optional(), holdMinutes: z.number().int().min(2).max(60).optional(),
      partnerShareBps: z.number().int().min(0).max(10_000).nullable().optional(),
    }), body);
    return this.locations.update(actor(a), id, b as Parameters<LocationsService["update"]>[2]);
  }

  @Put("locations/:id/pools/:kind")
  async capacity(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Param("kind") kind: string, @Body() body: unknown) {
    const k = validate(PoolKind, kind);
    const b = validate(z.object({ capacity: z.number().int().min(0).max(5000) }), body);
    return this.locations.setCapacity(actor(a), id, k, b.capacity);
  }

  @Put("locations/:id/zones")
  async zones(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ zones: z.array(z.object({
      code: z.string().trim().min(1).max(8), label: Text(80), serves: PoolKind, bays: z.number().int().min(0).max(5000),
      direction: z.string().trim().max(300).transform((s) => (s === "" ? null : s)).nullable(),
    })).max(30) }), body);
    return this.locations.setZones(actor(a), id, b.zones);
  }

  @Put("locations/:id/hours")
  async hours(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ hours: z.array(z.object({ weekday: z.number().int().min(0).max(6), opens: Time, closes: Time })).max(7) }), body);
    return this.locations.setHours(actor(a), id, b.hours);
  }

  @Post("locations/:id/tariffs")
  async tariff(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({
      hourlyRateKobo: Kobo, serviceFeeKobo: Kobo.default(0n), minHours: z.number().int().min(1).max(24), maxHours: z.number().int().min(1).max(72),
    }).refine((t) => t.maxHours >= t.minHours, { message: "The longest booking must be at least the shortest.", path: ["maxHours"] }), body);
    return this.locations.newTariff(actor(a), id, b);
  }

  @Post("locations/:id/status")
  @HttpCode(HttpStatus.OK)
  async status(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ status: z.enum(["live", "paused"]) }), body);
    return this.locations.setStatus(actor(a), id, b.status);
  }

  /** US-055: a gate device for this location. The one-time code is shown once and never stored. */
  @Post("locations/:id/devices")
  async enrolDevice(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ label: Text(80) }), body);
    await this.locations.get(id, { includeDrafts: true });
    const r = await this.gate.createDevice({ lotId: id, label: b.label, createdBy: actor(a).label });
    await this.locations.audit(this.pool, actor(a), "device.create", id, "gate_device", r.deviceId, null, { label: b.label });
    return r;
  }

  @Post("devices/:deviceId/revoke")
  @HttpCode(HttpStatus.OK)
  async revokeDevice(@CurrentAdmin() a: AdminClaims, @Param("deviceId", ParseUUIDPipe) deviceId: string, @Body() body: unknown) {
    const b = validate(z.object({ reason: Text(200) }), body);
    const { rows: [d] } = await this.pool.query<{ lot_id: string }>("SELECT lot_id FROM gate_device WHERE id = $1", [deviceId]);
    if (!d) throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such device.");
    await this.gate.revokeDevice(deviceId, b.reason);
    await this.locations.audit(this.pool, actor(a), "device.revoke", d.lot_id, "gate_device", deviceId, null, { reason: b.reason });
    return { revoked: true };
  }

  /** Attendants sign in to the gate app with a username and password set here. */
  @Post("locations/:id/attendants")
  async addAttendant(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ name: Text(80), username: z.string().trim().min(1, "Choose a username.").max(60), password: Password }), body);
    await this.locations.get(id, { includeDrafts: true });
    const attendantId = await this.accounts.createAttendant(actor(a), id, b);
    await this.locations.audit(this.pool, actor(a), "attendant.create", id, "staff_account", attendantId, null, { name: b.name, username: b.username.trim().toLowerCase() });
    return { id: attendantId };
  }

  @Post("attendants/:id/password")
  @HttpCode(HttpStatus.OK)
  async attendantPassword(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ password: Password, username: z.string().trim().max(60).optional() }), body);
    const lotId = await this.accounts.setAttendantPassword(actor(a), id, b.password, b.username || undefined);
    await this.locations.audit(this.pool, actor(a), "attendant.password", lotId, "staff_account", id, null, {});
    return { ok: true };
  }

  @Post("attendants/:id/:state")
  @HttpCode(HttpStatus.OK)
  async attendantState(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Param("state") state: string) {
    if (state !== "deactivate" && state !== "reactivate") throw new ApiError(HttpStatus.NOT_FOUND, "NOT_FOUND", "No such action.");
    const lotId = await this.accounts.setAttendantActive(id, state === "reactivate");
    await this.locations.audit(this.pool, actor(a), `attendant.${state}`, lotId, "staff_account", id, null, {});
    return { ok: true };
  }

  private async devices(lotId: string) {
    const { rows } = await this.pool.query<{ id: string; label: string; enrolled_at: Date | null; revoked_at: Date | null; created_at: Date }>(
      "SELECT id, label, enrolled_at, revoked_at, created_at FROM gate_device WHERE lot_id = $1 ORDER BY created_at DESC", [lotId]);
    return rows.map((d) => ({ id: d.id, label: d.label, state: d.revoked_at ? "revoked" : d.enrolled_at ? "enrolled" : "awaiting enrolment", createdAt: d.created_at.toISOString() }));
  }

  private async attendants(lotId: string) {
    const { rows } = await this.pool.query<{ id: string; display_name: string; username: string | null; active: boolean; last_login_at: Date | null }>(
      "SELECT id, display_name, username, active, last_login_at FROM staff_account WHERE lot_id = $1 AND role = 'attendant' ORDER BY display_name", [lotId]);
    return rows.map((s) => ({ id: s.id, name: s.display_name, username: s.username, active: s.active, lastLoginAt: s.last_login_at?.toISOString() ?? null }));
  }
}
