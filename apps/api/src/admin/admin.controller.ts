import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Patch, Post, Put, UseGuards } from "@nestjs/common";
import type pg from "pg";
import { z } from "zod";
import { normaliseNigerianMobile } from "@availo/shared";
import { OtpService } from "../auth/otp.service.js";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";
import { validate } from "../common/validate.js";
import { GateAuthService } from "../gate/gate-auth.service.js";
import { LocationsService, type Actor } from "../locations/locations.service.js";
import { AdminAuthService, AdminGuard, CurrentAdmin, type AdminClaims } from "./admin-auth.js";

const Mobile = z.string().transform((s, ctx) => {
  const r = normaliseNigerianMobile(s);
  if (!r.ok) { ctx.addIssue({ code: "custom", message: "Enter a Nigerian mobile number." }); return z.NEVER; }
  return r.e164;
});
const Text = (max = 200) => z.string().trim().min(1).max(max);
const OptText = (max = 500) => z.string().trim().max(max).transform((s) => (s === "" ? null : s)).nullable().optional();
const PoolKind = z.enum(["campus", "open", "accessible"]);
const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Use HH:MM, e.g. 07:00 or 24:00.");
const Kobo = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));

const actor = (a: AdminClaims): Actor => ({ id: a.staffId, label: `${a.name} (${a.role})` });

/** Console sign-in: mobile OTP (requested through /auth/otp/request like everyone else), then an authenticator code. */
@Controller("admin/auth")
export class AdminAuthController {
  constructor(
    @Inject(OtpService) private readonly otp: OtpService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Post("verify")
  @HttpCode(HttpStatus.OK)
  async verify(@Body() body: unknown) {
    const b = validate(z.object({ mobile: Mobile, code: z.string() }), body);
    await this.otp.verify(b.mobile, b.code);
    return this.auth.afterOtp(b.mobile);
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
    @Inject(PG_POOL) private readonly pool: pg.Pool,
  ) {}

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

  @Post("locations/:id/attendants")
  async addAttendant(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ mobile: Mobile, name: Text(80) }), body);
    await this.locations.get(id, { includeDrafts: true });
    let attendantId: string;
    try {
      attendantId = await this.gate.createAttendant({ lotId: id, mobile: b.mobile, name: b.name, createdBy: actor(a).label });
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new ApiError(HttpStatus.CONFLICT, "ALREADY_STAFF", "That number already belongs to a staff account.");
      throw err;
    }
    await this.locations.audit(this.pool, actor(a), "attendant.create", id, "staff_account", attendantId, null, { name: b.name });
    return { id: attendantId };
  }

  private async devices(lotId: string) {
    const { rows } = await this.pool.query<{ id: string; label: string; enrolled_at: Date | null; revoked_at: Date | null; created_at: Date }>(
      "SELECT id, label, enrolled_at, revoked_at, created_at FROM gate_device WHERE lot_id = $1 ORDER BY created_at DESC", [lotId]);
    return rows.map((d) => ({ id: d.id, label: d.label, state: d.revoked_at ? "revoked" : d.enrolled_at ? "enrolled" : "awaiting enrolment", createdAt: d.created_at.toISOString() }));
  }

  private async attendants(lotId: string) {
    const { rows } = await this.pool.query<{ id: string; display_name: string; mobile_e164: string; active: boolean }>(
      "SELECT id, display_name, mobile_e164, active FROM staff_account WHERE lot_id = $1 AND role = 'attendant' ORDER BY display_name", [lotId]);
    return rows.map((s) => ({ id: s.id, name: s.display_name, mobile: s.mobile_e164, active: s.active }));
  }
}
