import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { z } from "zod";
import { normaliseNigerianMobile } from "@availo/shared";
import { AdminGuard, CurrentAdmin, type AdminClaims } from "../admin/admin-auth.js";
import { validate } from "../common/validate.js";
import { COURSES, ORGANISATION_TYPES, TRAINING_STATUSES, TrainingService } from "./training.service.js";

const Opt = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters.`).optional().transform((s) => (s ? s : null));

const Request_ = z.object({
  audience: z.enum(["individual", "group"], { message: "Choose who the training is for." }),
  name: z.string().trim().min(1, "Fill this in.").max(120, "Keep this under 120 characters."),
  organisation: Opt(160),
  organisationType: z.enum(ORGANISATION_TYPES).optional().or(z.literal("").transform(() => undefined)),
  mobile: z.string().transform((s, ctx) => {
    const r = normaliseNigerianMobile(s);
    if (!r.ok) { ctx.addIssue({ code: "custom", message: "Enter a Nigerian mobile number, e.g. 0803 123 4567." }); return z.NEVER; }
    return r.e164;
  }),
  email: z.string().trim().max(200).optional().transform((s) => (s ? s : null))
    .refine((s) => s === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), "Enter an email address like name@example.com, or leave it empty."),
  people: z.union([z.number(), z.string()]).transform((v, ctx) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 100000) { ctx.addIssue({ code: "custom", message: "Enter how many people, as a whole number." }); return z.NEVER; }
    return n;
  }),
  courses: z.array(z.enum(COURSES)).min(1, "Choose at least one course.").max(5).transform((c) => [...new Set(c)]),
  location: Opt(400),
  preferredMonth: z.string().trim().optional().transform((s, ctx) => {
    if (!s) return null;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) { ctx.addIssue({ code: "custom", message: "Choose a month, or leave it empty." }); return z.NEVER; }
    return s;
  }),
  message: Opt(3000),
  consent: z.literal("yes", { message: "Tick this so we can contact you about your request." }),
  // Hidden from people; a bot that fills it is answered as if it succeeded and nothing is stored.
  website: z.string().optional(),
}).superRefine((b, ctx) => {
  if (b.audience === "group" && !b.organisation) ctx.addIssue({ code: "custom", path: ["organisation"], message: "Enter the organisation's name." });
});

function sourceOf(req: Request): string {
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf) return cf;
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff) return xff.split(",")[0]!.trim();
  return req.ip ?? "unknown";
}
const actor = (a: AdminClaims) => ({ id: a.staffId, label: `${a.name} (${a.role})` });

@Controller()
export class TrainingController {
  constructor(@Inject(TrainingService) private readonly training: TrainingService) {}

  @Post("training-enquiries")
  @HttpCode(HttpStatus.CREATED)
  async submit(@Body() body: unknown, @Req() req: Request) {
    const b = validate(Request_, body);
    if (b.website) return { reference: "AV-T-000000" };
    return this.training.submit({
      audience: b.audience, name: b.name, organisation: b.organisation, organisationType: b.organisationType ?? null,
      mobileE164: b.mobile, email: b.email, people: b.audience === "individual" ? Math.min(b.people, 10) : b.people,
      courses: b.courses, location: b.location, preferredMonth: b.preferredMonth, message: b.message,
    }, sourceOf(req));
  }

  @Get("admin/training-enquiries")
  @UseGuards(AdminGuard)
  list() { return this.training.list(); }

  @Get("admin/training-enquiries/:id")
  @UseGuards(AdminGuard)
  get(@Param("id", ParseUUIDPipe) id: string) { return this.training.get(id); }

  @Post("admin/training-enquiries/:id/status")
  @UseGuards(AdminGuard)
  @HttpCode(HttpStatus.OK)
  setStatus(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ status: z.enum(TRAINING_STATUSES) }), body);
    return this.training.setStatus(actor(a), id, b.status);
  }
}
