import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { normalisePlate } from "@availo/shared";
import { ApiError } from "../common/errors.js";
import { validate } from "../common/validate.js";
import { PassService } from "../passes/pass.service.js";
import { AllowRevokedDevice, AttendantGuard, DEVICE_HEADER, Gate, type GateContext } from "./attendant.guard.js";
import { GateAuthService } from "./gate-auth.service.js";
import { GateSyncService } from "./gate-sync.service.js";

const GateEvent = z.object({
  id: z.uuid(),
  kind: z.enum(["entry", "exit"]),
  method: z.enum(["qr", "pin", "plate", "manual"]),
  passId: z.uuid().optional(),
  plate: z.string().max(20).optional(),
  reason: z.string().trim().min(3).max(500).optional(),
  deviceResult: z.string().min(1).max(40),
  plateConfirmed: z.boolean(),
  occurredAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  recordedOffline: z.boolean(),
}).refine((e) => e.method !== "manual" || !!e.reason, { message: "A manual exception needs a reason.", path: ["reason"] });

@Controller("gate")
export class GateController {
  constructor(
    @Inject(GateAuthService) private readonly auth: GateAuthService,
    @Inject(PassService) private readonly passes: PassService,
    @Inject(GateSyncService) private readonly sync: GateSyncService,
  ) {}

  /** One-time: turns an administrator-issued code into this phone's device token. */
  @Post("devices/enrol")
  async enrol(@Body() body: unknown) {
    const { enrolmentCode } = validate(z.object({ enrolmentCode: z.string().min(10).max(20) }), body);
    return this.auth.enrol(enrolmentCode);
  }

  /** Attendant sign-in: username and password set in the console, on an enrolled phone. */
  @Post("auth/login")
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: unknown, @Headers(DEVICE_HEADER) deviceToken?: string) {
    const input = validate(z.object({ username: z.string().trim().min(1, "Enter your username.").max(60), password: z.string().min(1, "Enter your password.").max(200) }), body);
    const device = await this.auth.deviceFromToken(deviceToken);
    if (!device) throw new ApiError(HttpStatus.UNAUTHORIZED, "DEVICE_NOT_ENROLLED", "Enrol this phone as a gate device first.");
    return this.auth.login(input.username, input.password, device);
  }

  /** NFR-OFF-01: every authorised pass for the next 24 hours, plus vehicles still on site. */
  @Get("cache")
  @UseGuards(AttendantGuard)
  async cache(@Gate() gate: GateContext) {
    return this.passes.gateCache(gate.lotId);
  }

  /** NFR-OFF-03: send queued records, oldest first. Safe to repeat. */
  @Post("events")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AttendantGuard)
  @AllowRevokedDevice()
  async events(@Gate() gate: GateContext, @Body() body: unknown) {
    const { events } = validate(z.object({ events: z.array(GateEvent).min(1).max(500) }), body);
    const normalised = events.map((e) => ({ ...e, plate: e.plate ? (normalisePlate(e.plate)?.normalised ?? e.plate) : undefined }));
    const results = await this.sync.sync(gate, normalised);
    return { results, ...(gate.device.revoked ? { purge: true } : {}) };
  }
}
