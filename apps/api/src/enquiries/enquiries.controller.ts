import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post, Req, Res, UploadedFiles, UseGuards, UseInterceptors } from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { Request, Response } from "express";
import { z } from "zod";
import { normaliseNigerianMobile } from "@availo/shared";
import { AdminGuard, CurrentAdmin, type AdminClaims } from "../admin/admin-auth.js";
import { validate } from "../common/validate.js";
import { ENQUIRY_STATUSES, EnquiriesService, PROPERTY_TYPES, type UploadedFile } from "./enquiries.service.js";
import { MAX_FILE_BYTES, MAX_FILES } from "./files.js";

const Text = (max: number) => z.string().trim().min(1, "Fill this in.").max(max, `Keep this under ${max} characters.`);
const Opt = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters.`).optional().transform((s) => (s ? s : null));
const Mobile = z.string().transform((s, ctx) => {
  const r = normaliseNigerianMobile(s);
  if (!r.ok) { ctx.addIssue({ code: "custom", message: "Enter a Nigerian mobile number, e.g. 0803 123 4567." }); return z.NEVER; }
  return r.e164;
});

const Enquiry = z.object({
  name: Text(120),
  organisation: Text(160),
  role: Opt(120),
  mobile: Mobile,
  email: z.string().trim().max(200).optional().transform((s) => (s ? s : null))
    .refine((s) => s === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), "Enter an email address like name@example.com, or leave it empty."),
  propertyType: z.enum(PROPERTY_TYPES, { message: "Choose the kind of property." }),
  area: Text(160),
  address: Opt(400),
  spaces: z.string().trim().optional().transform((s, ctx) => {
    if (!s) return null;
    const n = Number(s);
    if (!Number.isInteger(n) || n < 1 || n > 100000) { ctx.addIssue({ code: "custom", message: "Enter a whole number of spaces, or leave it empty." }); return z.NEVER; }
    return n;
  }),
  availability: Opt(1000),
  message: Opt(3000),
  consent: z.literal("yes", { message: "Tick this so we can contact you about your enquiry." }),
  // Hidden from people; a bot that fills it is answered as if it succeeded and nothing is stored.
  website: z.string().optional(),
});

const actor = (a: AdminClaims) => ({ id: a.staffId, label: `${a.name} (${a.role})` });

/** The sender as Cloudflare saw them, then as the proxy saw them; used only for a keyed hash. */
function sourceOf(req: Request): string {
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf) return cf;
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff) return xff.split(",")[0]!.trim();
  return req.ip ?? "unknown";
}

/** "List your parking" from the website: a public form with up to five attachments. */
@Controller()
export class EnquiriesController {
  constructor(@Inject(EnquiriesService) private readonly enquiries: EnquiriesService) {}

  @Post("partner-enquiries")
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FilesInterceptor("attachments", MAX_FILES, { limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES, fields: 30, fieldSize: 8 * 1024 } }))
  async submit(@Body() body: unknown, @UploadedFiles() files: UploadedFile[] | undefined, @Req() req: Request) {
    const b = validate(Enquiry, body);
    if (b.website) return { reference: "AV-P-000000", attachments: 0 };
    return this.enquiries.submit({
      name: b.name, organisation: b.organisation, role: b.role, mobileE164: b.mobile, email: b.email, propertyType: b.propertyType,
      area: b.area, address: b.address, spaces: b.spaces, availability: b.availability, message: b.message,
    }, files ?? [], sourceOf(req));
  }

  @Get("admin/enquiries")
  @UseGuards(AdminGuard)
  list() { return this.enquiries.list(); }

  @Get("admin/enquiries/:id")
  @UseGuards(AdminGuard)
  get(@Param("id", ParseUUIDPipe) id: string) { return this.enquiries.get(id); }

  @Post("admin/enquiries/:id/status")
  @UseGuards(AdminGuard)
  @HttpCode(HttpStatus.OK)
  setStatus(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = validate(z.object({ status: z.enum(ENQUIRY_STATUSES) }), body);
    return this.enquiries.setStatus(actor(a), id, b.status);
  }

  @Get("admin/enquiries/:id/attachments/:attachmentId")
  @UseGuards(AdminGuard)
  async download(@CurrentAdmin() a: AdminClaims, @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string, @Res() res: Response) {
    const f = await this.enquiries.attachment(actor(a), id, attachmentId);
    res.setHeader("Content-Type", f.content_type);
    res.setHeader("Content-Disposition", `attachment; filename="${f.filename.replace(/"/g, "")}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.send(f.data);
  }
}
