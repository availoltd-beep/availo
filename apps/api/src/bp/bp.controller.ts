import { Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Query, UseGuards, Body } from "@nestjs/common";
import { z } from "zod";
import { bpProblem, normaliseNigerianMobile } from "@availo/shared";
import { AdminGuard } from "../admin/admin-auth.js";
import { AuthGuard, CurrentUser } from "../auth/auth.guard.js";
import type { AccessClaims } from "../auth/tokens.service.js";
import { validate } from "../common/validate.js";
import { AllowRevokedDevice, AttendantGuard, Gate, type GateContext } from "../gate/attendant.guard.js";
import { BpService } from "./bp.service.js";

const Check = z.object({
  id: z.uuid(),
  kind: z.literal("bp_check"),
  occurredAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  recordedOffline: z.boolean(),
  systolic: z.number().int(),
  diastolic: z.number().int(),
  pulse: z.number().int().nullable().optional(),
  offerTo: z.string().max(20).nullable().optional(),
}).superRefine((c, ctx) => {
  const problem = bpProblem(c.systolic, c.diastolic, c.pulse ?? null);
  if (problem) ctx.addIssue({ code: "custom", path: ["systolic"], message: problem });
});

@Controller()
export class BpController {
  constructor(@Inject(BpService) private readonly bp: BpService) {}

  /** Readings from the gate's offline queue. Safe to repeat; a revoked phone may still send what it holds. */
  @Post("gate/bp-checks")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AttendantGuard)
  @AllowRevokedDevice()
  async record(@Gate() gate: GateContext, @Body() body: unknown) {
    const { checks } = validate(z.object({ checks: z.array(Check).min(1).max(500) }), body);
    const results = await this.bp.record(gate, checks.map((c) => {
      const n = c.offerTo ? normaliseNigerianMobile(c.offerTo) : null;
      return { id: c.id, measuredAt: c.occurredAt, systolic: c.systolic, diastolic: c.diastolic, pulse: c.pulse ?? null,
        recordedOffline: c.recordedOffline, offerTo: n?.ok ? n.e164 : null };
    }));
    return { results: results.map((r) => ({ ...r, flags: [] })) };
  }

  @Get("me/bp-checks")
  @UseGuards(AuthGuard)
  mine(@CurrentUser() u: AccessClaims) { return this.bp.mine(u.userId); }

  @Post("me/bp-checks/:id/keep")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  keep(@CurrentUser() u: AccessClaims, @Param("id", ParseUUIDPipe) id: string) { return this.bp.keep(u.userId, id); }

  @Delete("me/bp-checks/:id")
  @UseGuards(AuthGuard)
  forget(@CurrentUser() u: AccessClaims, @Param("id", ParseUUIDPipe) id: string) { return this.bp.forget(u.userId, id); }

  @Get("admin/bp-checks")
  @UseGuards(AdminGuard)
  summary(@Query("days") days?: string) {
    const d = Number(days ?? 30);
    return this.bp.summary([7, 30, 90, 365].includes(d) ? d : 30);
  }
}
