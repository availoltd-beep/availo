/**
 * "List your parking" from the website: the public form, its attachments, spam limits, and the
 * console's view of what came in.
 */
import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate, seed, SEED } from "@availo/db";
import { AppModule } from "../src/app.module.js";
import { fromBase32, stepAt, totpAt } from "../src/admin/totp.js";
import { loadConfig } from "../src/config.js";
import { detectType, safeFilename } from "../src/enquiries/files.js";
import { DevSmsSender } from "../src/sms/sms.js";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/availo_test";
const T0 = new Date("2029-12-31T12:00:00Z");
const clock = { t: T0, now() { return this.t; }, advance(s: number) { this.t = new Date(this.t.getTime() + s * 1000); } };
const sms = new DevSmsSender();
const pool = new pg.Pool({ connectionString: DATABASE_URL });
let app: INestApplication;
const http = () => request(app.getHttpServer());

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(300, 2)]);
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(300, 3)]);

function form(fields: Record<string, string> = {}, ip = "198.51.100.7") {
  const r = http().post("/partner-enquiries").set("CF-Connecting-IP", ip);
  const all = {
    name: "Bola Adeyemi", organisation: "Harbour View Hotel", mobile: "0803 123 4567", email: "bola@example.com",
    propertyType: "hotel", area: "Victoria Island, Lagos", spaces: "40", availability: "Weekdays 9am to 5pm",
    message: "Guest car park is mostly empty on weekdays.", consent: "yes", ...fields,
  };
  for (const [k, v] of Object.entries(all)) r.field(k, v);
  return r;
}
const lastCode = (m: string) => /\b(\d{6})\b/.exec(sms.lastTo(m)?.body ?? "")?.[1] ?? "";
async function adminToken() {
  const mobile = SEED.admins[0].mobile;
  await http().post("/auth/otp/request").send({ mobile }).expect(202);
  const r = await http().post("/admin/auth/verify").send({ mobile, code: lastCode(mobile) }).expect(200);
  const m = await http().post("/admin/auth/mfa").send({ mfaToken: r.body.mfaToken, code: totpAt(fromBase32(r.body.secret), stepAt(clock.now())) }).expect(200);
  return m.body.accessToken as string;
}

beforeAll(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(loadConfig({ NODE_ENV: "test", DATABASE_URL }), { clock, sms })] }).compile();
  app = mod.createNestApplication({ logger: false });
  await app.init();
});
beforeEach(async () => {
  clock.t = T0;
  const c = await pool.connect();
  try { await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;"); await migrate(c); await seed(c); } finally { c.release(); }
});
afterAll(async () => { await app.close(); await pool.end(); });

describe("Attachment types", () => {
  it("are decided by the file's own bytes, not its name", () => {
    expect(detectType(PNG)?.contentType).toBe("image/png");
    expect(detectType(PDF)?.contentType).toBe("application/pdf");
    expect(detectType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))?.ext).toBe("jpg");
    expect(detectType(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(8)]))?.ext).toBe("heic");
    expect(detectType(EXE)).toBeNull();
    expect(detectType(Buffer.from("PK\u0003\u0004 not a word file"))).toBeNull();
    expect(safeFilename("../../etc/passwd.pdf", "pdf", 0)).toBe("....etcpasswd.pdf");
    expect(safeFilename("Car park (front).exe", "png", 1)).toBe("Car park front.png");
    expect(safeFilename("", "jpg", 2)).toBe("attachment-3.jpg");
  });
});

describe("POST /partner-enquiries", () => {
  it("stores the enquiry and its photos and documents, and returns a reference", async () => {
    const r = await form().attach("attachments", PNG, "car park.png").attach("attachments", PDF, "site plan.pdf").expect(201);
    expect(r.body).toMatchObject({ attachments: 2 });
    expect(r.body.reference).toMatch(/^AV-P-\d{6}$/);
    const { rows: [e] } = await pool.query("SELECT * FROM partner_enquiry");
    expect(e).toMatchObject({ name: "Bola Adeyemi", mobile_e164: "+2348031234567", property_type: "hotel", spaces: 40, status: "new" });
    expect(JSON.stringify(e)).not.toContain("198.51.100.7");
    const { rows: files } = await pool.query("SELECT filename, content_type, size_bytes FROM partner_enquiry_attachment ORDER BY filename");
    expect(files).toEqual([
      { filename: "car park.png", content_type: "image/png", size_bytes: PNG.length },
      { filename: "site plan.pdf", content_type: "application/pdf", size_bytes: PDF.length },
    ]);
  });

  it("works with no attachments and with only the required fields", async () => {
    await form({ email: "", spaces: "", availability: "", message: "" }).expect(201);
  });

  it("refuses a file that isn't a PDF, photo or Word document, whatever it is called, and stores nothing", async () => {
    const r = await form().attach("attachments", EXE, "photo.jpg").expect(415);
    expect(r.body.error.code).toBe("FILE_TYPE_NOT_ALLOWED");
    expect((await pool.query("SELECT count(*)::int AS n FROM partner_enquiry")).rows[0].n).toBe(0);
  });

  it("refuses more than five files and files over 8 MB", async () => {
    const six = form();
    for (let i = 0; i < 6; i++) six.attach("attachments", PNG, `p${i}.png`);
    expect((await six).status).toBeGreaterThanOrEqual(400);
    const big = Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024)]);
    expect((await form().attach("attachments", big, "big.png")).status).toBe(413);
    expect((await pool.query("SELECT count(*)::int AS n FROM partner_enquiry")).rows[0].n).toBe(0);
  });

  it("says which fields need correcting", async () => {
    const r = await form({ mobile: "12345", consent: "", propertyType: "castle", name: " " }).expect(400);
    const paths = (r.body.error.fields as Array<{ path: string }>).map((f) => f.path).sort();
    expect(paths).toEqual(["consent", "mobile", "name", "propertyType"]);
  });

  it("answers a bot that fills the hidden field as if it worked, and stores nothing", async () => {
    await form({ website: "http://spam.example" }).expect(201);
    expect((await pool.query("SELECT count(*)::int AS n FROM partner_enquiry")).rows[0].n).toBe(0);
  });

  it("takes five enquiries an hour from one sender, then asks them to wait; others are unaffected", async () => {
    for (let i = 0; i < 5; i++) await form().expect(201);
    expect((await form().expect(429)).body.error.code).toBe("TOO_MANY_ENQUIRIES");
    await form({}, "203.0.113.9").expect(201);
    clock.advance(3601);
    await form().expect(201);
  });
});

describe("Enquiries in the console", () => {
  it("are for administrators only", async () => {
    await http().get("/admin/enquiries").expect(401);
  });

  it("lists, opens, changes status and downloads attachments, auditing each status change and download", async () => {
    const { body: { reference } } = await form().attach("attachments", PDF, "site plan.pdf").expect(201);
    const tok = await adminToken();
    const auth = { Authorization: `Bearer ${tok}` };
    const list = await http().get("/admin/enquiries").set(auth).expect(200);
    expect(list.body.newCount).toBe(1);
    expect(list.body.enquiries[0]).toMatchObject({ reference, organisation: "Harbour View Hotel", attachments: 1, status: "new" });
    const id = list.body.enquiries[0].id as string;

    const one = await http().get(`/admin/enquiries/${id}`).set(auth).expect(200);
    expect(one.body).toMatchObject({ mobile: "+2348031234567", email: "bola@example.com", message: "Guest car park is mostly empty on weekdays." });
    expect(one.body.attachments).toHaveLength(1);
    expect(one.body.attachments[0].data).toBeUndefined();

    const file = await http().get(`/admin/enquiries/${id}/attachments/${one.body.attachments[0].id}`).set(auth)
      .buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); })
      .expect(200);
    expect(file.headers["content-type"]).toBe("application/pdf");
    expect(file.headers["content-disposition"]).toBe('attachment; filename="site plan.pdf"');
    expect(file.headers["x-content-type-options"]).toBe("nosniff");
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);

    const s = await http().post(`/admin/enquiries/${id}/status`).set(auth).send({ status: "contacted" }).expect(200);
    expect(s.body).toMatchObject({ status: "contacted", statusChangedBy: SEED.admins[0].name });
    const { rows: audit } = await pool.query("SELECT action FROM audit_log WHERE entity = 'partner_enquiry' ORDER BY created_at, id");
    expect(audit.map((a) => a.action)).toEqual(["enquiry.attachment_downloaded", "enquiry.status"]);
  });
});
