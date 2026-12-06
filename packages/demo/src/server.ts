import { checkAvailability, convertHoldWithin, minimumCapacity, peakOccupancy, placeHold, reserve, withinOpeningHours, type RejectReason, type ReservationStore } from "@availo/engine";
import { pinHash, publicKeyFor, qrText, signPass, toBase64Url, fromBase64Url, type GatePassEntry } from "@availo/pass";
import { bpBand, normaliseNigerianMobile, normalisePlate } from "@availo/shared";

interface BpIn { id: string; occurredAt: string; systolic: number; diastolic: number; pulse?: number | null; offerTo?: string | null }
import { createStore, PROFILES, tariffOf, type Db, type DemoZone, type PoolKind } from "./store.js";

/**
 * A stand-in for the Availo API that runs in the browser, for the clickable demo.
 *
 * It answers the same requests with the same shapes as apps/api, and every
 * booking, hold and conversion goes through the real engine (@availo/engine);
 * passes are signed and PINs hashed with the real pass code (@availo/pass).
 * What it does not have: a database, a real payment provider, real text
 * messages, PDFs, and the server's security (tokens are opaque random strings).
 */

export interface DemoRequest { method: string; path: string; headers: Record<string, string>; body?: unknown }
export interface DemoResponse { status: number; body?: unknown }

class Fail extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly detail: Record<string, unknown> = {}) { super(message); }
}

const REJECTIONS: Record<RejectReason, [number, string]> = {
  USER_NOT_FOUND: [401, "Sign in again to continue."],
  USER_NOT_BOOKABLE: [403, "This account cannot make bookings right now. Contact the operations team."],
  LOCATION_NOT_FOUND: [404, "That location does not exist. Choose another location."],
  LOCATION_NOT_BOOKABLE: [409, "This location is not taking bookings right now. Choose another location."],
  USER_TYPE_NOT_ACCEPTED: [403, "This location does not take bookings from your type of account."],
  OUTSIDE_OPENING_HOURS: [422, "That time is outside this location's opening hours. Choose a time when it is open."],
  VEHICLE_NOT_REGISTERED: [422, "Choose one of the vehicles registered to your account."],
  WALLET_PATH_NOT_AVAILABLE: [422, "Bookings at this location are paid at checkout, not from a wallet."],
  CHECKOUT_PATH_NOT_AVAILABLE: [422, "Bookings at this location are paid from your wallet. Top up if your balance is short."],
  CHECKOUT_IN_PROGRESS: [409, "You already have a checkout in progress. Finish paying for it or cancel it first."],
  VEHICLE_ALREADY_BOOKED: [409, "That vehicle is already booked for part of this time. Choose another time or vehicle."],
  NOT_ELIGIBLE: [403, "Accessible bays are reserved for accounts verified as eligible."],
  INVALID_WINDOW: [422, "Choose a start time in the future and a duration within the lot's limits."],
  NO_TARIFF: [409, "This lot is not taking bookings right now."],
  NO_CAPACITY: [409, "There is no space available for that time. Try another time."],
  INSUFFICIENT_BALANCE: [402, "Your balance does not cover this booking. Top up to continue."],
};
const reject = (r: RejectReason, detail: Record<string, unknown> = {}) => new Fail(REJECTIONS[r][0], r, REJECTIONS[r][1], detail);

const uuid = () => crypto.randomUUID();
const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
const randomDigits = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => String(b % 10)).join("");
const iso = (d: Date) => d.toISOString();

export const DEMO = {
  enrolmentCode: "DEMO1-GATE1",
  // The demo is a stand-in in the browser, so these passwords are plain demo values, never real ones.
  attendant: { username: "bola.gate", password: "gate-demo-password", name: "Bola Gate" },
  admin: { username: "admin", password: "availo-dev-password", name: "Operations Admin" },
  drivers: [
    { name: "Adaeze Okafor", mobile: "+2348030000001", staffNo: "UNILAG-S-0001", plate: "LND123AB", credit: 500_000 },
    { name: "Tunde Bakare", mobile: "+2348030000002", staffNo: "UNILAG-S-0002", plate: "KJA456CD", credit: 300_000 },
    { name: "Ngozi Eze", mobile: "+2348030000003", staffNo: "UNILAG-S-0003", plate: "EKY789EF", credit: 100_000 },
  ],
  guest: { name: "Chidi Nwosu", mobile: "+2348030000010", plate: "APP321GH" },
};

const DAYS = (list: number[], o: string, c: string) => list.map((weekday) => ({ weekday, opensMin: toMin(o), closesMin: toMin(c) }));
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The same three locations, tariffs and people as the development seed (packages/db/src/seed.ts). */
export function freshDb(): Db {
  const scian = uuid(), unilag = uuid(), hotel = uuid();
  const at = "2000-01-01T00:00:00.000Z";
  // Early entry is a per-location setting (15 minutes at the pilot). The demo admits up to 12 hours early, so a
  // booking made now can be scanned now rather than at its start time.
  const base = { address: null, building: null, entrancePhotoUrl: null, earlyEntryMinutes: 720, holdMinutes: 10, partnerShareBps: null, status: "live" as const };
  const db: Db = {
    v: 3,
    keys: { privateKey: toBase64Url(crypto.getRandomValues(new Uint8Array(32))), keyId: 1 },
    locations: [
      { ...base, id: scian, slug: "scian", name: "SCIAN National Secretariat", property: "Spinal Cord Injuries Association of Nigeria", propertyKind: "private_property",
        profile: "open_field", area: "Lagos", building: "National Secretariat grounds", gateDirections: "Enter by the main gate. The attendant will direct you to your zone.",
        zones: [
          { code: "A", label: "Zone A", serves: "accessible", bays: 2, direction: "Nearest the main building entrance, on the left." },
          { code: "B", label: "Zone B", serves: "open", bays: 10, direction: "Straight ahead from the gate." },
          { code: "C", label: "Zone C", serves: "open", bays: 8, direction: "Along the right-hand fence." },
        ], hours: DAYS([1, 2, 3, 4, 5, 6], "07:00", "19:00") },
      { ...base, id: unilag, slug: "unilag", name: "UNILAG Pilot Lot", property: "University of Lagos", propertyKind: "university", profile: "university", area: "Akoka, Yaba",
        gateDirections: null, zones: [{ code: "P", label: "Pilot lot", serves: "open", bays: 20, direction: "All bays in the pilot lot." }], hours: DAYS([1, 2, 3, 4, 5, 6], "06:00", "21:00") },
      { ...base, id: hotel, slug: "hotel", name: "Hotel partner car park", property: "Hotel partner (name to confirm)", propertyKind: "hotel", profile: "hotel", area: "Lagos",
        gateDirections: "Use the public parking entrance, not the hotel guest entrance.",
        zones: [
          { code: "P1", label: "Level P1", serves: "open", bays: 15, direction: "Public bays, ramp down from the entrance." },
          { code: "P1A", label: "Level P1 accessible", serves: "accessible", bays: 2, direction: "Beside the lift on P1." },
        ], hours: DAYS([0, 1, 2, 3, 4, 5, 6], "00:00", "24:00") },
    ],
    pools: [
      { id: uuid(), lotId: scian, kind: "open", capacity: 18 }, { id: uuid(), lotId: scian, kind: "accessible", capacity: 2 },
      { id: uuid(), lotId: unilag, kind: "campus", capacity: 12 }, { id: uuid(), lotId: unilag, kind: "open", capacity: 6 }, { id: uuid(), lotId: unilag, kind: "accessible", capacity: 2 },
      { id: uuid(), lotId: hotel, kind: "open", capacity: 15 }, { id: uuid(), lotId: hotel, kind: "accessible", capacity: 2 },
    ],
    tariffs: [
      { id: uuid(), lotId: scian, rate: 50_000, fee: 0, minHours: 1, maxHours: 12, at },
      { id: uuid(), lotId: unilag, rate: 50_000, fee: 0, minHours: 1, maxHours: 12, at },
      { id: uuid(), lotId: hotel, rate: 70_000, fee: 0, minHours: 1, maxHours: 12, at },
    ],
    admins: [{ id: uuid(), ...DEMO.admin, role: "platform_admin", status: "active", createdAt: at, lastLoginAt: null }],
    audit: [],
    rules: {
      staff: { walletEnabled: true, requiresId: true, label: "Staff number" },
      student: { walletEnabled: true, requiresId: true, label: "Matriculation number" },
      guest: { walletEnabled: false, requiresId: false, label: "" },
    },
    users: [], vehicles: [], wallet: [], reservations: [], holds: [], payments: [], provider: {}, passes: [], sessions: [], gateEvents: [],
    otps: {}, tokens: {},
    // The demo gate starts enrolled-ready at SCIAN, the live pilot.
    attendants: [{ id: uuid(), ...DEMO.attendant, lotId: scian, active: true, lastLoginAt: null }],
    devices: [{ id: uuid(), label: "Gate phone 1", code: DEMO.enrolmentCode, token: null, lotId: scian, revoked: false, at }],
    sms: [], lastPassShown: null, bp: [],
  };
  const now = iso(new Date());
  for (const d of DEMO.drivers) {
    const id = uuid();
    db.users.push({ id, mobile: d.mobile, name: d.name, userType: "staff", campusId: d.staffNo, email: null, state: "verified" });
    db.vehicles.push({ id: uuid(), userId: id, plate: d.plate });
    db.wallet.push({ id: uuid(), userId: id, type: "allocation", amount: d.credit, allocated: d.credit, reference: `GRANT-${hex(3)}`, at: now });
  }
  const gid = uuid();
  db.users.push({ id: gid, mobile: DEMO.guest.mobile, name: DEMO.guest.name, userType: "guest", campusId: null, email: null, state: "verified" });
  db.vehicles.push({ id: uuid(), userId: gid, plate: DEMO.guest.plate });
  return db;
}

export interface ServerHooks {
  /** Called after every request that changed something, so the page can save and redraw. */
  changed(db: Db): void;
  /** Where the demo's own pages live, to build the payment page and return links. */
  base: string;
}

export class DemoServer {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly store: ReservationStore;

  constructor(private db: Db, private readonly hooks: ServerHooks) {
    this.store = createStore(() => this.db, (d) => { this.db = d; }, uuid);
  }

  get data(): Db { return this.db; }

  /** One request at a time, as if each ran in its own transaction against one database. */
  handle(req: DemoRequest): Promise<DemoResponse> {
    const run = this.queue.then(() => this.route(req));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async route(req: DemoRequest): Promise<DemoResponse> {
    const url = new URL(req.path, "http://demo");
    const p = url.pathname;
    const m = req.method.toUpperCase();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const q = url.searchParams;
    const before = JSON.stringify(this.db);
    try {
      const body = await this.dispatch(m, p, b, q, req.headers);
      const status = m === "POST" && (/^\/(registrations|reservations|checkouts|top-ups|admin\/locations)$/.test(p) || /^\/admin\/locations\/[^/]+\/(tariffs|devices|attendants)$/.test(p) || p === "/admin/auth/register") ? 201 : p === "/auth/otp/request" ? 202 : 200;
      return { status, body };
    } catch (e) {
      if (e instanceof Fail) return { status: e.status, body: { error: { code: e.code, message: e.message, ...e.detail } } };
      console.error(e);
      return { status: 500, body: { error: { code: "ERROR", message: "Something went wrong in the demo. Reset it and try again." } } };
    } finally {
      if (JSON.stringify(this.db) !== before) this.hooks.changed(this.db);
    }
  }

  private async dispatch(m: string, p: string, b: Record<string, unknown>, q: URLSearchParams, h: Record<string, string>): Promise<unknown> {
    let x: RegExpExecArray | null;
    // ——— Sign-in ———
    if (m === "POST" && p === "/auth/otp/request") return this.otpRequest(String(b.mobile ?? ""));
    if (m === "POST" && p === "/auth/otp/verify") return this.otpVerify(String(b.mobile ?? ""), String(b.code ?? ""));
    if (m === "POST" && p === "/auth/refresh") return this.refresh(String(b.refreshToken ?? ""));
    if (m === "POST" && p === "/registrations") return this.register(b);
    // ——— Locations: public, before sign-in (US-137) ———
    if (m === "GET" && p === "/locations") return this.locationList(false);
    if (m === "GET" && (x = /^\/locations\/([^/]+)$/.exec(p))) { const l = this.locationView(x[1]!); if (l.status === "draft") return notFound(); return l; }
    // ——— Console (US-139) ———
    if (m === "POST" && p === "/admin/auth/login") return this.adminSignIn(String(b.username ?? ""), String(b.password ?? ""));
    if (m === "POST" && p === "/admin/auth/register") return this.adminRegister(b);
    if (m === "GET" && p.startsWith("/admin/auth/reset/")) throw new Fail(410, "RESET_LINK_INVALID", "This reset link has expired or has already been used. Ask a platform administrator for a new one.");
    if (p.startsWith("/admin/")) return this.admin(m, p, b, h);
    // ——— Gate ———
    if (m === "POST" && p === "/gate/devices/enrol") return this.enrol(String(b.enrolmentCode ?? ""));
    if (m === "POST" && p === "/gate/auth/login") return this.attendantSignIn(String(b.username ?? ""), String(b.password ?? ""), h["x-gate-device"]);
    if (m === "GET" && p === "/gate/cache") return this.gateCache(this.attendant(h));
    if (m === "POST" && p === "/gate/bp-checks") return this.bpRecord(this.attendant(h), (b.checks ?? []) as BpIn[]);
    if (m === "POST" && p === "/gate/events") { this.attendant(h); return this.gateEvents((b.events ?? []) as GateEventIn[]); }
    // ——— Driver ———
    const user = this.driver(h);
    if (m === "GET" && p === "/me/bp-checks") return this.bpMine(user.id);
    if (m === "POST" && (x = /^\/me\/bp-checks\/([^/]+)\/keep$/.exec(p))) { const r = this.db.bp.find((y) => y.id === x![1] && y.userId === user.id); if (!r) return notFound(); r.kept = true; return this.bpMine(user.id); }
    if (m === "DELETE" && (x = /^\/me\/bp-checks\/([^/]+)$/.exec(p))) { const r = this.db.bp.find((y) => y.id === x![1] && y.userId === user.id); if (!r) return notFound(); r.userId = null; r.kept = false; return this.bpMine(user.id); }
    if (m === "GET" && p === "/me") return this.me(user);
    if (m === "GET" && p === "/lots") return this.locationList(false);
    if (m === "GET" && (x = /^\/lots\/([^/]+)\/availability$/.exec(p))) return this.availability(user, x[1]!, q);
    if (m === "GET" && p === "/reservations") return this.myReservations(user);
    if (m === "POST" && p === "/reservations") return this.reserve(user, b, h["idempotency-key"]);
    if (m === "GET" && (x = /^\/reservations\/([^/]+)\/pass$/.exec(p))) return this.pass(user, x[1]!);
    if (m === "GET" && (x = /^\/reservations\/([^/]+)$/.exec(p))) return this.reservationView(user, x[1]!) ?? notFound();
    if (m === "GET" && p === "/wallet") return this.wallet(user);
    if (m === "GET" && p === "/wallet/rules") return { minTopUpKobo: "50000", maxTopUpKobo: "5000000", maxBalanceKobo: "10000000", consumptionOrder: "allocated_first" };
    if (m === "POST" && p === "/top-ups") return this.startTopUp(user, String(b.amountKobo ?? "0"), h["idempotency-key"]);
    if (m === "GET" && (x = /^\/top-ups\/([^/]+)$/.exec(p))) return this.topUpView(user, x[1]!);
    if (m === "POST" && (x = /^\/top-ups\/([^/]+)\/verify$/.exec(p))) { const v = this.topUpView(user, x[1]!); if (v.state === "pending") await this.settle(v.reference); return this.topUpView(user, x[1]!); }
    if (m === "POST" && p === "/checkouts") return this.startCheckout(user, b, h["idempotency-key"]);
    if (m === "GET" && (x = /^\/checkouts\/([^/]+)$/.exec(p))) return this.checkoutView(user, x[1]!);
    if (m === "POST" && (x = /^\/checkouts\/([^/]+)\/verify$/.exec(p))) { const v = this.checkoutView(user, x[1]!); if (v.payment && v.state !== "confirmed") await this.settle(v.payment.reference); return this.checkoutView(user, x[1]!); }
    if (m === "DELETE" && (x = /^\/checkouts\/([^/]+)$/.exec(p))) return this.cancelCheckout(user, x[1]!);
    if (m === "GET" && p === "/payments") return this.history(user);
    if (m === "GET" && (/receipt\.pdf$/.test(p) || p === "/statement.pdf")) {
      throw new Fail(501, "DEMO_UNAVAILABLE", "PDF receipts and statements are made by the real server. They aren't part of this demo.");
    }
    return notFound();
  }

  // ——— Messages ———

  private sms(to: string, body: string) {
    this.db.sms.push({ id: (this.db.sms.at(-1)?.id ?? 0) + 1, to, body, at: iso(new Date()) });
  }

  // ——— Sign-in (US-001) ———

  private mobile(raw: string): string {
    const r = normaliseNigerianMobile(raw);
    if (!r.ok) throw new Fail(400, "VALIDATION_FAILED", "Some fields need correcting.", { fields: [{ path: "mobile", message: "Enter a Nigerian mobile number, e.g. 0803 123 4567 or +234 803 123 4567." }] });
    return r.e164;
  }

  private otpRequest(raw: string) {
    const mobile = this.mobile(raw);
    const code = randomDigits(6);
    this.db.otps[mobile] = { code, expiresAt: iso(new Date(Date.now() + 5 * 60_000)) };
    this.sms(mobile, `Your Availo code is ${code}. It expires in 5 minutes. Don't share it.`);
    return { expiresInSeconds: 300, resendAfterSeconds: 60 };
  }

  private checkOtp(mobile: string, code: string) {
    const o = this.db.otps[mobile];
    if (!o || o.code !== code.trim() || Date.parse(o.expiresAt) < Date.now()) throw new Fail(400, "INVALID_CODE", "That code is wrong or has expired. Request a new one.");
    delete this.db.otps[mobile];
  }

  private issue(userId: string) {
    const accessToken = `a.${hex(16)}`, refreshToken = `r.${hex(16)}`;
    this.db.tokens[accessToken] = { userId, kind: "access", expiresAt: iso(new Date(Date.now() + 12 * 3_600_000)) };
    this.db.tokens[refreshToken] = { userId, kind: "refresh", expiresAt: iso(new Date(Date.now() + 30 * 86_400_000)) };
    return { accessToken, refreshToken, expiresIn: 43_200 };
  }

  private otpVerify(raw: string, code: string) {
    const mobile = this.mobile(raw);
    this.checkOtp(mobile, code);
    const u = this.db.users.find((x) => x.mobile === mobile);
    if (!u) {
      const registrationToken = `g.${hex(16)}`;
      this.db.tokens[registrationToken] = { userId: "", kind: "registration", mobile, expiresAt: iso(new Date(Date.now() + 30 * 60_000)) };
      return { status: "registration_required", registrationToken };
    }
    return { status: "signed_in", ...this.issue(u.id) };
  }

  private refresh(token: string) {
    const t = this.db.tokens[token];
    if (!t || t.kind !== "refresh") throw new Fail(401, "UNAUTHENTICATED", "Sign in again to continue.");
    delete this.db.tokens[token];
    return this.issue(t.userId);
  }

  private driver(h: Record<string, string>) {
    const token = (h.authorization ?? "").replace(/^Bearer /, "");
    const t = this.db.tokens[token];
    const u = t?.kind === "access" && Date.parse(t.expiresAt) > Date.now() ? this.db.users.find((x) => x.id === t.userId) : undefined;
    if (!u) throw new Fail(401, "UNAUTHENTICATED", "Sign in again to continue.");
    return u;
  }

  // ——— Registration (US-001 … US-006, US-131) ———

  private register(b: Record<string, unknown>) {
    const t = this.db.tokens[String(b.registrationToken ?? "")];
    if (!t || t.kind !== "registration") throw new Fail(401, "UNAUTHENTICATED", "Your sign-in code has expired. Start again.");
    const mobile = t.mobile!;
    const name = String(b.name ?? "").trim();
    const userType = String(b.userType ?? "") as "staff" | "student" | "guest";
    const rule = this.db.rules[userType];
    const fields: Array<{ path: string; message: string }> = [];
    if (name.length < 2) fields.push({ path: "name", message: "Enter your name as it should appear on your pass." });
    if (!rule) fields.push({ path: "userType", message: "Choose Staff, Student or Guest." });
    const campusId = rule?.requiresId ? String(b.campusIdentifier ?? "").trim().toUpperCase() : null;
    if (rule?.requiresId && !campusId) fields.push({ path: "campusIdentifier", message: `Enter your ${rule.label.toLowerCase()} as it appears on your ID card.` });
    const plateIn = String((b.vehicle as { plate?: string } | undefined)?.plate ?? "");
    const plate = normalisePlate(plateIn);
    if (!plate) fields.push({ path: "vehicle.plate", message: "Enter the registration number shown on the plate." });
    if (fields.length) throw new Fail(400, "VALIDATION_FAILED", "Some fields need correcting.", { fields });
    if (this.db.users.some((u) => u.mobile === mobile)) throw new Fail(409, "MOBILE_IN_USE", "This number already has an account. Sign in instead.");
    if (campusId && this.db.users.some((u) => u.campusId === campusId)) throw new Fail(409, "IDENTIFIER_IN_USE", `This ${rule!.label.toLowerCase()} is already registered to another account.`);
    if (this.db.vehicles.some((v) => v.plate === plate!.normalised)) throw new Fail(409, "PLATE_IN_USE", "This plate is registered to another account. Contact the operations team if it is yours.");
    const id = uuid();
    this.db.users.push({ id, mobile, name, userType, campusId, email: typeof b.email === "string" ? b.email : null, state: "verified" });
    const vid = uuid();
    this.db.vehicles.push({ id: vid, userId: id, plate: plate!.normalised });
    delete this.db.tokens[String(b.registrationToken)];
    return {
      user: { id, userType, verificationState: "verified" },
      vehicle: { id: vid, plate: plate!.normalised, ...(plate!.warning ? { warning: plate!.warning } : {}) },
      ...this.issue(id),
    };
  }

  private me(u: Db["users"][number]) {
    const wallet = this.db.rules[u.userType]!.walletEnabled;
    return {
      id: u.id, name: u.name, userType: u.userType, verificationState: u.state,
      vehicles: this.db.vehicles.filter((v) => v.userId === u.id).map((v) => ({ id: v.id, plate: v.plate })),
      walletBalanceKobo: wallet ? String(this.balance(u.id)) : null,
      hasWallet: wallet,
    };
  }

  private balance(userId: string) { return this.db.wallet.filter((w) => w.userId === userId).reduce((n, w) => n + w.amount, 0); }

  // ——— Locations (US-137, US-138, US-011) — the same shapes as apps/api's LocationsService ———

  private loc(id: string) {
    const l = this.db.locations.find((x) => x.id === id);
    if (!l) throw new Fail(404, "LOCATION_NOT_FOUND", "That location does not exist.");
    return l;
  }

  private claims(poolIds: string[], from: number, to: number) {
    const now = Date.now();
    const hit = (s: string, e: string) => Date.parse(s) < to && Date.parse(e) > from;
    return [
      ...this.db.reservations.filter((r) => poolIds.includes(r.poolId) && r.status === "confirmed" && hit(r.start, r.end)),
      ...this.db.holds.filter((h) => poolIds.includes(h.poolId) && !h.releasedAt && Date.parse(h.expiresAt) > now && hit(h.start, h.end)),
    ].map((c) => ({ poolId: c.poolId, window: { start: new Date(c.start), end: new Date(c.end) } }));
  }

  private locationView(id: string) {
    const l = this.loc(id);
    const pr = PROFILES[l.profile]!;
    const now = Date.now();
    const order: PoolKind[] = ["campus", "open", "accessible"];
    const pools = this.db.pools.filter((p) => p.lotId === id).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    const claims = this.claims(pools.map((p) => p.id), now, now + 3_600_000);
    const t = tariffOf(this.db, id);
    const weekday = new Date(now + 3_600_000).getUTCDay();
    const today = l.hours.find((h) => h.weekday === weekday);
    return {
      id: l.id, slug: l.slug, name: l.name, property: l.property, propertyKind: l.propertyKind, profile: l.profile, profileLabel: pr.label, status: l.status,
      area: l.area, address: l.address, building: l.building, gateDirections: l.gateDirections, entrancePhotoUrl: l.entrancePhotoUrl, gps: null,
      earlyEntryMinutes: l.earlyEntryMinutes, holdMinutes: l.holdMinutes, partnerShareBps: l.partnerShareBps,
      acceptedUserTypes: pr.accepted, walletUserTypes: pr.wallet, allowedPools: pr.allowed,
      hours: [...l.hours].sort((a, b) => a.weekday - b.weekday).map((h) => ({ weekday: h.weekday, day: DAY_NAMES[h.weekday]!, opens: hhmm(h.opensMin), closes: hhmm(h.closesMin) })),
      todayHours: l.hours.length === 0 ? "Open 24 hours" : today ? (today.opensMin === 0 && today.closesMin === 1440 ? "Open 24 hours" : `${hhmm(today.opensMin)}–${hhmm(today.closesMin)}`) : null,
      openNow: l.status === "live" && withinOpeningHours({ hours: l.hours, utcOffsetMinutes: 60 }, { start: new Date(now), end: new Date(now + 60_000) }),
      zones: l.zones,
      pools: pools.map((p) => ({ kind: p.kind, capacity: p.capacity, freeNow: Math.max(0, p.capacity - peakOccupancy(claims.filter((c) => c.poolId === p.id), { start: new Date(now), end: new Date(now + 3_600_000) })) })),
      tariff: t ? { id: t.id, hourlyRateKobo: String(t.rate), serviceFeeKobo: String(t.fee), minHours: t.minHours, maxHours: t.maxHours } : null,
    };
  }

  private locationList(includeDrafts: boolean) {
    return this.db.locations.filter((l) => includeDrafts || l.status !== "draft")
      .sort((a, b) => Number(a.status === "paused") - Number(b.status === "paused") || a.name.localeCompare(b.name))
      .map((l) => this.locationView(l.id));
  }

  // ——— Console (US-139) ———

  private adminSignIn(rawUsername: string, password: string) {
    const username = rawUsername.trim().toLowerCase();
    const a = this.db.admins.find((x) => x.username === username);
    if (!a || a.password !== password) throw new Fail(401, "LOGIN_FAILED", "That username and password don't match.");
    if (a.status === "pending") throw new Fail(403, "ACCOUNT_PENDING", "Your account is waiting for a platform administrator to approve it.");
    if (a.status === "off") throw new Fail(403, "ACCOUNT_DISABLED", "This account has been switched off. Ask a platform administrator.");
    a.lastLoginAt = iso(new Date());
    // The demo skips the authenticator step; the real console asks for it after the password.
    const accessToken = `c.${hex(16)}`;
    this.db.tokens[accessToken] = { userId: a.id, kind: "admin", expiresAt: iso(new Date(Date.now() + 8 * 3_600_000)) };
    return { accessToken, expiresIn: 28_800, admin: { id: a.id, name: a.name, role: a.role } };
  }

  private adminRegister(b: Record<string, unknown>) {
    const username = String(b.username ?? "").trim().toLowerCase(), name = String(b.name ?? "").trim(), password = String(b.password ?? "");
    const fields: Array<{ path: string; message: string }> = [];
    if (!name) fields.push({ path: "name", message: "Enter your name." });
    if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) fields.push({ path: "username", message: "Use 3–40 letters, numbers, dots, dashes or underscores." });
    if (password.length < 10) fields.push({ path: "password", message: "Use at least 10 characters." });
    if (fields.length) throw new Fail(400, "VALIDATION_FAILED", "Some fields need correcting.", { fields });
    if (this.staffUsernameTaken(username)) throw new Fail(409, "USERNAME_TAKEN", "That username is taken.", { fields: [{ path: "username", message: "That username is taken. Try another." }] });
    this.db.admins.push({ id: uuid(), username, password, name, email: String(b.email ?? "").trim() || null, role: "ops_admin", status: "pending", createdAt: iso(new Date()), lastLoginAt: null });
    return { status: "pending" };
  }

  private staffUsernameTaken(username: string) {
    return this.db.admins.some((x) => x.username === username) || this.db.attendants.some((x) => x.username === username);
  }

  private accountList() {
    const order = { pending: 0, active: 1, off: 2 };
    return [...this.db.admins].sort((x, y) => order[x.status] - order[y.status]).map((x) => ({
      id: x.id, username: x.username, name: x.name, email: x.email ?? null, role: x.role, status: x.status, active: x.status === "active", pending: x.status === "pending",
      createdAt: x.createdAt, lastLoginAt: x.lastLoginAt, authenticator: false, hasPassword: true,
    }));
  }

  private audit(lotId: string, actor: string, action: string, before: unknown, after: unknown) {
    this.db.audit.push({ lotId, at: iso(new Date()), actor, action, before, after });
  }

  private readiness(id: string): string[] {
    const v = this.locationView(id);
    const missing: string[] = [];
    if (!v.pools.some((p) => p.kind !== "accessible" && p.capacity > 0)) missing.push("Set the number of bays in at least one general pool.");
    if (!v.tariff) missing.push("Set an hourly rate.");
    if (v.hours.length === 0) missing.push("Set opening hours.");
    if (v.zones.length === 0) missing.push("Add at least one zone so attendants can direct drivers.");
    if (!this.db.devices.some((d) => d.lotId === id && !d.revoked)) missing.push("Enrol at least one gate device.");
    return missing;
  }

  private admin(m: string, p: string, b: Record<string, unknown>, h: Record<string, string>): unknown {
    const t = this.db.tokens[(h.authorization ?? "").replace(/^Bearer /, "")];
    const a = t?.kind === "admin" && Date.parse(t.expiresAt) > Date.now() ? this.db.admins.find((x) => x.id === t.userId) : undefined;
    if (!a) throw new Fail(401, "UNAUTHENTICATED", "Sign in to the console again.");
    const actor = `${a.name} (${a.role})`;
    let x: RegExpExecArray | null;
    if (m === "GET" && p === "/admin/me") return { id: a.id, name: a.name, role: a.role };
    if (p.startsWith("/admin/accounts")) {
      if (a.role !== "platform_admin") throw new Fail(403, "PLATFORM_ADMIN_ONLY", "Only platform administrators can manage accounts.");
      if (m === "GET" && p === "/admin/accounts") return this.accountList();
      if (m === "POST" && (x = /^\/admin\/accounts\/([^/]+)\/([a-z-]+)$/.exec(p))) {
        const t2 = this.db.admins.find((y) => y.id === x![1]);
        if (!t2) return notFound();
        const action = x[2]!;
        if (action === "reset-link") return { link: "https://console.availosolutions.com/reset?token=demo-only", expiresAt: iso(new Date(Date.now() + 86_400_000)), username: t2.username };
        if ((action === "deactivate" || action === "role") && t2.id === a.id) throw new Fail(409, "NOT_YOURSELF", "You can't change your own account here.");
        if (action === "approve") { t2.status = "active"; t2.role = b.role === "platform_admin" ? "platform_admin" : "ops_admin"; }
        else if (action === "reject") this.db.admins = this.db.admins.filter((y) => y.id !== t2.id);
        else if (action === "deactivate") t2.status = "off";
        else if (action === "reactivate") t2.status = "active";
        else if (action === "role") t2.role = b.role === "platform_admin" ? "platform_admin" : "ops_admin";
        else if (action !== "reset-authenticator") return notFound();
        return this.accountList();
      }
      return notFound();
    }
    if (m === "POST" && (x = /^\/admin\/attendants\/([^/]+)\/(password|deactivate|reactivate)$/.exec(p))) {
      const s3 = this.db.attendants.find((y) => y.id === x![1]);
      if (!s3) return notFound();
      if (x[2] === "password") {
        const pw = String(b.password ?? "");
        if (pw.length < 10) throw new Fail(400, "VALIDATION_FAILED", "Some fields need correcting.", { fields: [{ path: "password", message: "Use at least 10 characters." }] });
        s3.password = pw;
      } else s3.active = x[2] === "reactivate";
      this.audit(s3.lotId, actor, `attendant.${x[2]}`, null, { username: s3.username });
      return { ok: true };
    }
    if (m === "GET" && p === "/admin/profiles") return Object.entries(PROFILES).map(([code, pr]) => ({ code, label: pr.label, allowedPools: pr.allowed, acceptedUserTypes: pr.accepted, walletUserTypes: pr.wallet }));
    if (m === "GET" && p === "/admin/locations") {
      const todayWat = (d: number) => new Date(d + 3_600_000).toISOString().slice(0, 10);
      return this.locationList(true).map((l) => ({
        ...l,
        devices: this.db.devices.filter((d) => d.lotId === l.id && !d.revoked).length,
        attendants: this.db.attendants.filter((s) => s.lotId === l.id).length,
        bookingsToday: this.db.reservations.filter((r) => r.lotId === l.id && r.status === "confirmed" && todayWat(Date.parse(r.start)) === todayWat(Date.now())).length,
      }));
    }
    if (m === "POST" && p === "/admin/locations") {
      const name = String(b.name ?? "").trim(), slug = String(b.slug ?? "").trim().toLowerCase(), profile = String(b.profile ?? "");
      const fields: Array<{ path: string; message: string }> = [];
      if (!String(b.propertyName ?? "").trim()) fields.push({ path: "propertyName", message: "Enter who owns or hosts the site." });
      if (!name) fields.push({ path: "name", message: "Enter the name drivers will see." });
      if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) fields.push({ path: "slug", message: "Use lower-case letters, digits and hyphens." });
      if (fields.length) throw new Fail(400, "VALIDATION_FAILED", "Some fields need correcting.", { fields });
      const pr = PROFILES[profile];
      if (!pr) throw new Fail(422, "UNKNOWN_PROFILE", "Choose one of the location types offered.");
      if (this.db.locations.some((l) => l.slug === slug)) throw new Fail(409, "SLUG_TAKEN", "Another location already uses that short name.");
      const id = uuid();
      const opt = (k: string) => { const v = String(b[k] ?? "").trim(); return v === "" ? null : v; };
      this.db.locations.push({ id, slug, name, property: String(b.propertyName).trim(), propertyKind: String(b.propertyKind ?? "private_property"), profile, status: "draft",
        area: opt("area"), address: opt("address"), building: opt("building"), gateDirections: opt("gateDirections"), entrancePhotoUrl: null,
        earlyEntryMinutes: 720, holdMinutes: 10, partnerShareBps: null, zones: [], hours: [] });
      for (const kind of pr.allowed) this.db.pools.push({ id: uuid(), lotId: id, kind, capacity: 0 });
      this.audit(id, actor, "location.create", null, { name, slug, profile });
      return this.locationView(id);
    }
    if (!(x = /^\/admin\/locations\/([^/]+)(\/.*)?$/.exec(p))) {
      if (m === "POST" && (x = /^\/admin\/devices\/([^/]+)\/revoke$/.exec(p))) {
        const d = this.db.devices.find((y) => y.id === x![1]);
        if (!d) return notFound();
        d.revoked = true;
        this.audit(d.lotId, actor, "device.revoke", null, { reason: String(b.reason ?? "") });
        return { revoked: true };
      }
      return notFound();
    }
    const id = x[1]!, rest = x[2] ?? "";
    const l = this.loc(id);
    if (m === "GET" && rest === "") {
      return {
        ...this.locationView(id), readiness: this.readiness(id),
        devices: this.db.devices.filter((d) => d.lotId === id).map((d) => ({ id: d.id, label: d.label, state: d.revoked ? "revoked" : d.token ? "enrolled" : "awaiting enrolment", createdAt: d.at })),
        attendants: this.db.attendants.filter((s) => s.lotId === id).map((s) => ({ id: s.id, name: s.name, username: s.username, active: s.active, lastLoginAt: s.lastLoginAt })),
        audit: [...this.db.audit].filter((e) => e.lotId === id).reverse(),
      };
    }
    if (m === "PATCH" && rest === "") {
      const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
      for (const k of ["name", "area", "address", "building", "gateDirections", "entrancePhotoUrl", "earlyEntryMinutes", "holdMinutes", "partnerShareBps"] as const) {
        if (!(k in b)) continue;
        const v = typeof b[k] === "string" && (b[k] as string).trim() === "" && k !== "name" ? null : b[k];
        before[k] = l[k]; after[k] = v;
        (l as Record<string, unknown>)[k] = v;
      }
      this.audit(id, actor, "location.update", before, after);
      return this.locationView(id);
    }
    if (m === "PUT" && (x = /^\/pools\/(campus|open|accessible)$/.exec(rest))) {
      const kind = x[1] as PoolKind, capacity = Number(b.capacity);
      if (!PROFILES[l.profile]!.allowed.includes(kind)) throw new Fail(422, "POOL_NOT_ALLOWED", "This type of location does not have that kind of bay.");
      if (!Number.isInteger(capacity) || capacity < 0) throw new Fail(400, "VALIDATION_FAILED", "Enter a whole number of bays.");
      let pool = this.db.pools.find((q) => q.lotId === id && q.kind === kind);
      if (!pool) { pool = { id: uuid(), lotId: id, kind, capacity: 0 }; this.db.pools.push(pool); }
      const floor = minimumCapacity(this.claims([pool.id], Date.now(), Date.parse("9999-01-01T00:00:00Z")), new Date());
      if (capacity < floor) throw new Fail(409, "CAPACITY_BELOW_COMMITTED", `${floor} ${floor === 1 ? "booking is" : "bookings are"} already committed at once in this pool. Set at least ${floor} bays, or wait until they end.`, { minimum: floor });
      this.audit(id, actor, "pool.capacity", { kind, capacity: pool.capacity }, { kind, capacity });
      pool.capacity = capacity;
      return this.locationView(id);
    }
    if (m === "PUT" && rest === "/zones") {
      const zones = ((b.zones ?? []) as DemoZone[]).map((z) => ({ code: String(z.code).trim().toUpperCase(), label: String(z.label).trim(), serves: z.serves, bays: Number(z.bays), direction: z.direction ? String(z.direction) : null }));
      if (zones.some((z) => !z.code || !z.label)) throw new Fail(400, "VALIDATION_FAILED", "Some fields need correcting.", { fields: [{ path: "zones", message: "Each zone needs a code and a name." }] });
      if (new Set(zones.map((z) => z.code)).size !== zones.length) throw new Fail(422, "DUPLICATE_ZONE", "Each zone needs its own code.");
      this.audit(id, actor, "zones.set", l.zones, zones);
      l.zones = zones;
      return this.locationView(id);
    }
    if (m === "PUT" && rest === "/hours") {
      const hours = ((b.hours ?? []) as Array<{ weekday: number; opens: string; closes: string }>);
      if (hours.length === 0) throw new Fail(422, "NO_OPEN_DAYS", "Open at least one day. To stop bookings, pause the location instead.");
      for (const hr of hours) {
        if (!/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(hr.opens) || !/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(hr.closes)) throw new Fail(400, "VALIDATION_FAILED", "Use HH:MM, e.g. 07:00 or 24:00.");
        if (toMin(hr.closes) <= toMin(hr.opens)) throw new Fail(422, "INVALID_HOURS", `${DAY_NAMES[hr.weekday]} closes before it opens.`);
      }
      this.audit(id, actor, "hours.set", l.hours, hours);
      l.hours = hours.map((hr) => ({ weekday: hr.weekday, opensMin: toMin(hr.opens), closesMin: toMin(hr.closes) }));
      return this.locationView(id);
    }
    if (m === "POST" && rest === "/tariffs") {
      const t = { id: uuid(), lotId: id, rate: Number(b.hourlyRateKobo), fee: Number(b.serviceFeeKobo ?? 0), minHours: Number(b.minHours), maxHours: Number(b.maxHours), at: iso(new Date()) };
      if (!(t.rate >= 0) || !(t.minHours >= 1) || t.maxHours < t.minHours) throw new Fail(400, "VALIDATION_FAILED", "Check the rate and the shortest and longest booking.");
      this.db.tariffs.push(t);
      this.audit(id, actor, "tariff.create", null, { hourlyRateKobo: String(t.rate), serviceFeeKobo: String(t.fee), minHours: t.minHours, maxHours: t.maxHours });
      return this.locationView(id);
    }
    if (m === "POST" && rest === "/status") {
      const status = String(b.status) as "live" | "paused";
      if (status === "live") { const missing = this.readiness(id); if (missing.length) throw new Fail(409, "NOT_READY", "This location is not ready to go live.", { missing }); }
      if (l.status !== status) { this.audit(id, actor, `location.${status === "live" ? (l.status === "paused" ? "resume" : "go_live") : "pause"}`, { status: l.status }, { status }); l.status = status; }
      return this.locationView(id);
    }
    if (m === "POST" && rest === "/devices") {
      const code = `${hex(3).slice(0, 5)}-${hex(3).slice(0, 5)}`;
      const d = { id: uuid(), label: String(b.label ?? "Gate phone").trim(), code, token: null, lotId: id, revoked: false, at: iso(new Date()) };
      this.db.devices.push(d);
      this.audit(id, actor, "device.create", null, { label: d.label });
      return { deviceId: d.id, enrolmentCode: code };
    }
    if (m === "POST" && rest === "/attendants") {
      const username = String(b.username ?? "").trim().toLowerCase(), password = String(b.password ?? "");
      const fields: Array<{ path: string; message: string }> = [];
      if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) fields.push({ path: "username", message: "Use 3–40 letters, numbers, dots, dashes or underscores." });
      if (password.length < 10) fields.push({ path: "password", message: "Use at least 10 characters." });
      if (fields.length) throw new Fail(400, "VALIDATION_FAILED", "Some fields need correcting.", { fields });
      if (this.staffUsernameTaken(username)) throw new Fail(409, "USERNAME_TAKEN", "That username is taken. Try another.");
      const s2 = { id: uuid(), username, password, name: String(b.name ?? "").trim() || "Attendant", lotId: id, active: true, lastLoginAt: null };
      this.db.attendants.push(s2);
      this.audit(id, actor, "attendant.create", null, { name: s2.name, username });
      return { id: s2.id };
    }
    return notFound();
  }

  // ——— Availability and booking (US-022, US-023) ———

  private window(q: URLSearchParams | Record<string, unknown>) {
    const get = (k: string) => (q instanceof URLSearchParams ? q.get(k) : (q[k] as string | number | undefined)) ?? "";
    const start = new Date(String(get("start")));
    const hours = Number(get("hours"));
    if (Number.isNaN(start.getTime()) || !Number.isInteger(hours) || hours < 1) throw new Fail(400, "VALIDATION_FAILED", "Some fields need correcting.");
    return { start, hours };
  }

  private async availability(u: Db["users"][number], lotId: string, q: URLSearchParams) {
    const { start, hours } = this.window(q);
    const r = await checkAvailability(this.store, { userId: u.id, lotId, start, hours, accessible: q.get("accessible") === "true", now: new Date() });
    if (!r.ok) throw reject(r.reason);
    const k = (v: bigint | null) => (v === null ? null : v.toString());
    return {
      window: { start: iso(r.window.start), end: iso(r.window.end) }, available: r.available, pools: r.pools,
      rateKobo: k(r.rateKobo), serviceFeeKobo: k(r.serviceFeeKobo), amountKobo: k(r.amountKobo), paymentPath: r.paymentPath,
      minHours: r.minHours, maxHours: r.maxHours, balanceBeforeKobo: k(r.balanceBeforeKobo), balanceAfterKobo: k(r.balanceAfterKobo),
      terms: { earlyCheckoutRefund: false, cancellation: "OD-11 pending", grace: "OD-09 pending", penalty: "OD-09 pending" },
    };
  }

  private async reserve(u: Db["users"][number], b: Record<string, unknown>, key?: string) {
    if (key) { const r = this.db.reservations.find((x) => x.userId === u.id && x.idempotencyKey === key); if (r) return this.reservationView(u, r.id); }
    const { start, hours } = this.window(b);
    const lotId = String(b.lotId), vehicleId = String(b.vehicleId);
    const r = await reserve(this.store, {
      reference: `AV-${hex(4)}`, userId: u.id, vehicleId, lotId, start, hours,
      ...(typeof b.accessible === "boolean" ? { accessible: b.accessible } : {}),
      ...(key ? { idempotencyKey: key } : {}), now: new Date(), consumptionOrder: "allocated_first",
    });
    if (!r.ok) {
      const detail: Record<string, unknown> = {};
      if (r.reason === "INSUFFICIENT_BALANCE") {
        const quote = await checkAvailability(this.store, { userId: u.id, lotId, start, hours, now: new Date() });
        if (quote.ok && quote.balanceAfterKobo !== null) detail.shortfallKobo = (-quote.balanceAfterKobo).toString();
      }
      throw reject(r.reason, detail);
    }
    this.issuePass(r.reservationId);
    return this.reservationView(u, r.reservationId);
  }

  private pool(id: string) { return this.db.pools.find((p) => p.id === id)!; }
  private plate(vehicleId: string) { return this.db.vehicles.find((v) => v.id === vehicleId)?.plate ?? ""; }

  private reservationView(u: Db["users"][number], id: string) {
    const r = this.db.reservations.find((x) => x.id === id && x.userId === u.id);
    if (!r) return null;
    return {
      id: r.id, reference: r.reference, lotId: r.lotId, pool: this.pool(r.poolId).kind, status: r.status, plate: this.plate(r.vehicleId),
      window: { start: r.start, end: r.end }, hours: r.hours, rateAppliedKobo: String(r.rate), serviceFeeKobo: String(r.fee), amountKobo: String(r.amount),
      walletEntryId: r.walletEntryId, paymentTransactionId: r.paymentId, paidBy: r.walletEntryId ? "wallet" : "checkout",
      passId: this.db.passes.find((p) => p.reservationId === r.id)?.id ?? null,
    };
  }

  private myReservations(u: Db["users"][number]) {
    const now = Date.now();
    return this.db.reservations.filter((r) => r.userId === u.id)
      .sort((a, c) => {
        const ap = Date.parse(a.end) < now, cp = Date.parse(c.end) < now;
        if (ap !== cp) return ap ? 1 : -1;
        return ap ? Date.parse(c.start) - Date.parse(a.start) : Date.parse(a.start) - Date.parse(c.start);
      })
      .map((r) => ({
        id: r.id, reference: r.reference, lot: { id: r.lotId, name: this.loc(r.lotId).name }, pool: this.pool(r.poolId).kind, status: r.status, plate: this.plate(r.vehicleId),
        window: { start: r.start, end: r.end }, hours: r.hours, amountKobo: String(r.amount),
        passId: this.db.passes.find((p) => p.reservationId === r.id)?.id ?? null,
        session: this.db.sessions.find((s) => s.reservationId === r.id)?.state ?? null, upcoming: Date.parse(r.end) > now,
      }));
  }

  private wallet(u: Db["users"][number]) {
    let running = 0;
    const rows = this.db.wallet.filter((w) => w.userId === u.id).map((w) => ({ ...w, running: (running += w.amount) }));
    return {
      balanceKobo: String(running),
      entries: rows.reverse().map((w) => ({ id: w.id, type: w.type, amountKobo: String(w.amount), reference: w.reference, at: w.at, balanceAfterKobo: String(w.running) })),
    };
  }

  // ——— Passes (US-033 … US-036) ———

  private issuePass(reservationId: string) {
    if (this.db.passes.some((p) => p.reservationId === reservationId)) return;
    const r = this.db.reservations.find((x) => x.id === reservationId)!;
    const live = new Set(this.db.passes.filter((p) => Date.parse(this.db.reservations.find((x) => x.id === p.reservationId)!.end) > Date.now() - 24 * 3_600_000).map((p) => p.pin));
    let pin = randomDigits(6);
    while (live.has(pin)) pin = randomDigits(6);
    const id = uuid();
    const { signedPart } = signPass({ passId: id, lotId: r.lotId, keyId: this.db.keys.keyId, privateKey: fromBase64Url(this.db.keys.privateKey)! });
    this.db.passes.push({ id, reservationId, lotId: r.lotId, signedPart, pin, totpSecret: toBase64Url(crypto.getRandomValues(new Uint8Array(32))), at: iso(new Date()) });
    const u = this.db.users.find((x) => x.id === r.userId)!;
    const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
    const end = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(r.end));
    this.sms(u.mobile, `Availo ${r.reference}: ${this.loc(r.lotId).name}, ${fmt.format(new Date(r.start))}–${end} WAT, ${this.plate(r.vehicleId)}. Gate PIN ${pin}. Pass: availo.app/passes/${r.reference}`);
  }

  private pass(u: Db["users"][number], reservationId: string) {
    const r = this.db.reservations.find((x) => x.id === reservationId && x.userId === u.id);
    if (!r) return notFound("No pass for that booking on your account.");
    this.issuePass(r.id);
    const p = this.db.passes.find((x) => x.reservationId === r.id)!;
    this.db.lastPassShown = p.id;
    return {
      passId: p.id, reference: r.reference, lot: { id: r.lotId, name: this.loc(r.lotId).name }, window: { start: r.start, end: r.end },
      earlyEntryMinutes: this.loc(r.lotId).earlyEntryMinutes, plate: this.plate(r.vehicleId), driverName: u.name,
      location: { name: this.loc(r.lotId).name, area: this.loc(r.lotId).area, gateDirections: this.loc(r.lotId).gateDirections, zones: this.loc(r.lotId).zones.filter((z) => (z.serves === "accessible") === (this.pool(r.poolId).kind === "accessible")) },
      accessible: this.pool(r.poolId).kind === "accessible", pool: this.pool(r.poolId).kind, pin: p.pin,
      qr: { signedPart: p.signedPart, totpSecret: p.totpSecret, stepSeconds: 30 }, status: r.status,
    };
  }

  /** What the driver's phone is showing right now: the same signed part and rotating code its screen draws. */
  currentQr(): string | null {
    const p = this.db.passes.find((x) => x.id === this.db.lastPassShown);
    return p ? qrText(p.signedPart, fromBase64Url(p.totpSecret)!, new Date()) : null;
  }

  // ——— Payments (US-016, US-017, US-134, US-135) ———

  private payment(userId: string, purpose: "checkout" | "top_up", amount: number, holdId: string | null, key: string | null, callbackUrl: string) {
    const u = this.db.users.find((x) => x.id === userId)!;
    const reference = purpose === "checkout" ? `AV-${hex(5)}-P` : `TU-${hex(5)}`;
    const id = uuid();
    this.db.payments.push({ id, reference, userId, purpose, amount, holdId, status: "initiated", fulfilment: "pending", note: null, channel: null, paidAt: null, idempotencyKey: key, at: iso(new Date()) });
    this.db.provider[reference] = { status: "abandoned", channel: null, amount, email: u.email ?? `${u.mobile.replace(/\D/g, "")}@drivers.availo.test`, callbackUrl };
    return this.db.payments.at(-1)!;
  }

  private authUrl(reference: string) { return `${this.hooks.base}pay.html?ref=${encodeURIComponent(reference)}`; }
  private appUrl(route: string, params: Record<string, string>) {
    return `${this.hooks.base}driver/index.html?${new URLSearchParams({ route, ...params })}`;
  }

  private async startCheckout(u: Db["users"][number], b: Record<string, unknown>, key?: string) {
    if (key) { const h = this.db.holds.find((x) => x.userId === u.id && x.idempotencyKey === key); if (h) return this.checkoutView(u, h.id); }
    const { start, hours } = this.window(b);
    const held = await placeHold(this.store, {
      reference: `AV-${hex(4)}`, userId: u.id, vehicleId: String(b.vehicleId), lotId: String(b.lotId), start, hours,
      ...(typeof b.accessible === "boolean" ? { accessible: b.accessible } : {}), ...(key ? { idempotencyKey: key } : {}),
      now: new Date(), holdMinutes: this.loc(String(b.lotId))?.holdMinutes ?? 10,
    });
    if (!held.ok) throw reject(held.reason, held.holdId ? { holdId: held.holdId } : {});
    this.payment(u.id, "checkout", Number(held.amountKobo), held.holdId, null, this.appUrl("/checkout/return", { hold: held.holdId }));
    return this.checkoutView(u, held.holdId);
  }

  private checkoutView(u: Db["users"][number], holdId: string) {
    const h = this.db.holds.find((x) => x.id === holdId && x.userId === u.id);
    if (!h) throw new Fail(404, "NOT_FOUND", "No checkout with that reference on your account.");
    const p = this.db.payments.filter((x) => x.holdId === holdId).at(-1);
    const r = this.db.reservations.find((x) => x.holdId === holdId);
    const now = Date.now();
    const state = r ? "confirmed" : p?.fulfilment === "refund_due" ? "refund_due"
      : h.releasedAt ? (h.releaseReason === "cancelled" ? "cancelled" : h.releaseReason === "payment_failed" ? "failed" : "expired")
      : Date.parse(h.expiresAt) <= now ? "expired" : "held";
    return {
      holdId: h.id, reference: h.reference, lotId: h.lotId, pool: this.pool(h.poolId).kind, state,
      window: { start: h.start, end: h.end }, hours: h.hours, rateKobo: String(h.rate), parkingKobo: String(h.amount - h.fee),
      serviceFeeKobo: String(h.fee), amountKobo: String(h.amount), expiresAt: h.expiresAt,
      secondsLeft: Math.max(0, Math.floor((Date.parse(h.expiresAt) - now) / 1000)),
      payment: p ? { id: p.id, reference: p.reference, status: p.status, fulfilment: p.fulfilment, note: p.note, authorizationUrl: state === "held" ? this.authUrl(p.reference) : null } : null,
      reservationId: r?.id ?? null,
    };
  }

  private async cancelCheckout(u: Db["users"][number], holdId: string) {
    const v = this.checkoutView(u, holdId);
    if (v.state === "confirmed") throw new Fail(409, "ALREADY_CONFIRMED", "This booking is already paid and confirmed.");
    const h = this.db.holds.find((x) => x.id === holdId)!;
    if (!h.releasedAt) { h.releasedAt = iso(new Date()); h.releaseReason = "cancelled"; }
    if (v.payment?.status === "initiated") {
      const r = await this.settle(v.payment.reference);
      if (r === "pending") { const p = this.db.payments.find((x) => x.id === v.payment!.id)!; p.status = "abandoned"; p.fulfilment = "not_applicable"; }
    }
    return this.checkoutView(u, holdId);
  }

  private startTopUp(u: Db["users"][number], amountRaw: string, key?: string) {
    if (key) { const p = this.db.payments.find((x) => x.userId === u.id && x.purpose === "top_up" && x.idempotencyKey === key); if (p) return this.topUpView(u, p.id); }
    if (!this.db.rules[u.userType]!.walletEnabled) throw reject("WALLET_PATH_NOT_AVAILABLE");
    const amount = Number(amountRaw);
    if (!Number.isInteger(amount) || amount < 50_000 || amount > 5_000_000) throw new Fail(422, "TOP_UP_OUT_OF_RANGE", "Top up between ₦500 and ₦50,000.", { minKobo: "50000", maxKobo: "5000000" });
    const pending = this.db.payments.filter((x) => x.userId === u.id && x.purpose === "top_up" && x.status === "initiated").reduce((n, x) => n + x.amount, 0);
    if (this.balance(u.id) + pending + amount > 10_000_000) throw new Fail(422, "BALANCE_LIMIT", "A wallet can hold at most ₦100,000.");
    const p = this.payment(u.id, "top_up", amount, null, key ?? null, "");
    this.db.provider[p.reference]!.callbackUrl = this.appUrl("/wallet/return", { payment: p.id });
    return this.topUpView(u, p.id);
  }

  private topUpView(u: Db["users"][number], id: string) {
    const p = this.db.payments.find((x) => x.id === id && x.userId === u.id && x.purpose === "top_up");
    if (!p) throw new Fail(404, "NOT_FOUND", "No top-up with that reference on your account.");
    const credited = this.db.wallet.some((w) => w.paymentId === p.id && w.type === "top_up");
    const state = credited ? "credited" : p.fulfilment === "refund_due" ? "refund_due" : p.status === "initiated" ? "pending" : p.status;
    return { paymentId: p.id, reference: p.reference, amountKobo: String(p.amount), state, authorizationUrl: state === "pending" ? this.authUrl(p.reference) : null, balanceKobo: String(this.balance(u.id)) };
  }

  /** Asks the stand-in provider what happened, then acts on it exactly once, as PaymentsService.settle does. */
  private async settle(reference: string): Promise<"confirmed" | "credited" | "refund_due" | "failed" | "pending"> {
    const p = this.db.payments.find((x) => x.reference === reference);
    const v = this.db.provider[reference];
    if (!p || !v) return "pending";
    if (p.status === "succeeded") return p.fulfilment === "refund_due" ? "refund_due" : p.purpose === "top_up" ? "credited" : "confirmed";
    if (v.status === "failed") {
      p.status = "failed"; p.fulfilment = "not_applicable";
      const h = this.db.holds.find((x) => x.id === p.holdId);
      if (h && !h.releasedAt) { h.releasedAt = iso(new Date()); h.releaseReason = "payment_failed"; }
      return "failed";
    }
    if (v.status !== "success") return "pending";
    p.status = "succeeded"; p.channel = v.channel; p.paidAt = iso(new Date());
    if (p.purpose === "top_up") {
      this.db.wallet.push({ id: uuid(), userId: p.userId, type: "top_up", amount: p.amount, allocated: 0, reference: p.reference, at: iso(new Date()), paymentId: p.id });
      p.fulfilment = "fulfilled";
      return "credited";
    }
    const converted = await this.store.transaction((tx) => convertHoldWithin(tx, { holdId: p.holdId!, paymentTransactionId: p.id, now: new Date() }));
    if (!converted.ok || converted.alreadyConverted) {
      p.fulfilment = "refund_due";
      p.note = !converted.ok && converted.reason === "HOLD_CANCELLED" ? "The checkout was cancelled before the payment completed."
        : !converted.ok && converted.reason === "NO_CAPACITY" ? "The hold had lapsed and the space was taken before the payment completed."
        : "Duplicate payment: this booking was already paid.";
      const h = this.db.holds.find((x) => x.id === p.holdId);
      if (h && !h.releasedAt) { h.releasedAt = iso(new Date()); h.releaseReason = "payment_failed"; }
      return "refund_due";
    }
    p.fulfilment = "fulfilled";
    this.issuePass(converted.reservationId);
    return "confirmed";
  }

  /** The stand-in provider's hosted page reports what the driver did. */
  providerPage(reference: string) {
    const v = this.db.provider[reference];
    return v ? { reference, amountKobo: v.amount, email: v.email, callbackUrl: v.callbackUrl, status: v.status } : null;
  }
  providerOutcome(reference: string, outcome: "success" | "failed", channel: string) {
    const v = this.db.provider[reference];
    if (!v || v.status === "success") return;
    v.status = outcome;
    v.channel = channel;
    this.hooks.changed(this.db);
    // The provider's webhook, as it would arrive at the API: settled in turn with every other request.
    if (outcome === "success") {
      const run = this.queue.then(() => this.settle(reference)).then(() => this.hooks.changed(this.db));
      this.queue = run.catch(() => undefined);
    }
  }

  private history(u: Db["users"][number]) {
    const items = [
      ...this.db.payments.filter((p) => p.userId === u.id && (p.status === "succeeded" || p.status === "failed")).map((p) => {
        const r = this.db.reservations.find((x) => x.paymentId === p.id);
        return {
          kind: p.purpose, id: p.id, paymentId: p.id, reference: p.reference, amountKobo: String(p.amount), at: p.paidAt ?? p.at,
          status: p.status === "succeeded" ? p.fulfilment : p.status, note: p.note, channel: p.channel,
          booking: r ? { id: r.id, reference: r.reference, lot: this.loc(r.lotId).name, window: { start: r.start, end: r.end } } : null,
          receipt: false,
        };
      }),
      ...this.db.payments.filter((p) => p.userId === u.id && p.fulfilment === "refund_due").map((p) => ({
        kind: "refund", id: `rf-${p.id}`, paymentId: p.id, reference: p.reference, amountKobo: String(-p.amount), at: p.paidAt ?? p.at,
        status: "processed", note: p.note, channel: p.channel, booking: null, receipt: false,
      })),
      ...this.db.wallet.filter((w) => w.userId === u.id && w.type === "allocation").map((w) => ({
        kind: "allocation", id: w.id, paymentId: null, reference: w.reference, amountKobo: String(w.amount), at: w.at, status: "credited", note: null, channel: null, booking: null, receipt: false,
      })),
    ];
    return items.sort((a, c) => Date.parse(c.at) - Date.parse(a.at));
  }

  // ——— Gate (US-037 … US-042, US-055) ———

  private enrol(code: string) {
    const d = this.db.devices.find((x) => x.code === code.trim().toUpperCase() && !x.token);
    if (!d) throw new Fail(400, "INVALID_ENROLMENT", "That enrolment code is wrong or has already been used.");
    d.token = `d.${hex(16)}`;
    return { deviceId: d.id, deviceToken: d.token, lotId: d.lotId };
  }

  private attendantSignIn(rawUsername: string, password: string, deviceToken?: string) {
    const d = this.db.devices.find((x) => x.token && x.token === deviceToken && !x.revoked);
    if (!d) throw new Fail(401, "DEVICE_NOT_ENROLLED", "Enrol this phone as a gate device first.");
    const a = this.db.attendants.find((x) => x.username === rawUsername.trim().toLowerCase());
    if (!a || a.password !== password) throw new Fail(401, "LOGIN_FAILED", "That username and password don't match.");
    if (!a.active) throw new Fail(403, "ACCOUNT_DISABLED", "This account has been switched off. Ask your supervisor.");
    if (a.lotId !== d.lotId) throw new Fail(403, "NOT_AN_ATTENDANT_HERE", "You're not an attendant at this phone's location.");
    a.lastLoginAt = iso(new Date());
    const accessToken = `t.${hex(16)}`;
    this.db.tokens[accessToken] = { userId: a.id, kind: "attendant", deviceId: d.id, expiresAt: iso(new Date(Date.now() + 12 * 3_600_000)) };
    return { accessToken, expiresIn: 43_200, attendant: { id: a.id, name: a.name }, lotId: d.lotId };
  }

  // ——— Free BP checks: taken at the gate, kept in the driver app only if the driver says so ———
  private bpRecord(lotId: string, checks: BpIn[]) {
    return { results: checks.map((c) => {
      if (this.db.bp.some((y) => y.id === c.id)) return { id: c.id, outcome: "duplicate", flags: [] };
      const n = c.offerTo ? normaliseNigerianMobile(c.offerTo) : null;
      const user = n?.ok ? this.db.users.find((u) => u.mobile === n.e164) : undefined;
      this.db.bp.push({ id: c.id, lotId, measuredAt: c.occurredAt, systolic: c.systolic, diastolic: c.diastolic, pulse: c.pulse ?? null, userId: user?.id ?? null, kept: false });
      return { id: c.id, outcome: "accepted", flags: [] };
    }) };
  }

  private bpMine(userId: string) {
    const view = (r: Db["bp"][number]) => ({
      id: r.id, measuredAt: r.measuredAt, systolic: r.systolic, diastolic: r.diastolic, pulse: r.pulse,
      location: this.db.locations.find((l) => l.id === r.lotId)?.name ?? "Availo car park",
      offerExpiresAt: r.kept ? null : iso(new Date(Date.parse(r.measuredAt) + 7 * 86_400_000)), ...bpBand(r.systolic, r.diastolic),
    });
    const mine = this.db.bp.filter((r) => r.userId === userId).sort((a, b) => b.measuredAt.localeCompare(a.measuredAt));
    return { offered: mine.filter((r) => !r.kept).map(view), kept: mine.filter((r) => r.kept).map(view) };
  }

  private attendant(h: Record<string, string>) {
    const t = this.db.tokens[(h.authorization ?? "").replace(/^Bearer /, "")];
    const d = this.db.devices.find((x) => x.token && x.token === h["x-gate-device"]);
    if (!t || t.kind !== "attendant" || !d || t.deviceId !== d.id) throw new Fail(401, "UNAUTHENTICATED", "Sign in again to sync.");
    if (d.revoked) throw new Fail(403, "DEVICE_REVOKED", "This device is no longer authorised. Its gate data has been removed.", { purge: true });
    return d.lotId;
  }

  private gateCache(lotId: string) {
    const now = Date.now(), until = now + 24 * 3_600_000;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const pub = toBase64Url(publicKeyFor(fromBase64Url(this.db.keys.privateKey)!));
    const passes: GatePassEntry[] = [];
    for (const p of this.db.passes) {
      const r = this.db.reservations.find((x) => x.id === p.reservationId)!;
      if (r.lotId !== lotId) continue;
      const s = this.db.sessions.find((x) => x.reservationId === r.id);
      if (!((Date.parse(r.end) > now && Date.parse(r.start) < until) || s?.state === "active")) continue;
      passes.push({
        passId: p.id, lotId: r.lotId, reference: r.reference, driverName: this.db.users.find((u) => u.id === r.userId)!.name, plate: this.plate(r.vehicleId),
        start: r.start, end: r.end, earlyEntryMinutes: this.loc(lotId).earlyEntryMinutes, accessible: this.pool(r.poolId).kind === "accessible",
        status: r.status === "confirmed" ? "active" : "cancelled", totpSecret: p.totpSecret, pinHash: pinHash(salt, r.lotId, p.pin),
        onSite: s?.state === "active", exited: s?.state === "ended",
      });
    }
    const v = this.locationView(lotId);
    const location = { id: v.id, name: v.name, profile: v.profile, profileLabel: v.profileLabel, status: v.status, area: v.area, todayHours: v.todayHours, zones: v.zones };
    return { lotId, lotName: v.name, location, pinSalt: toBase64Url(salt), generatedAt: iso(new Date(now)), validUntil: iso(new Date(until)), publicKeys: [{ keyId: this.db.keys.keyId, publicKey: pub }], passes };
  }

  private gateEvents(events: GateEventIn[]) {
    const results = events.map((e) => {
      const prev = this.db.gateEvents.find((x) => x.id === e.id);
      if (prev) return { id: e.id, outcome: "duplicate", flags: prev.flags };
      const flags: string[] = [];
      if (e.method === "manual") flags.push("MANUAL_EXCEPTION");
      const p = e.passId ? this.db.passes.find((x) => x.id === e.passId) : undefined;
      const r = p ? this.db.reservations.find((x) => x.id === p.reservationId) : undefined;
      if (e.passId && !r) flags.push("UNKNOWN_PASS");
      if (r?.status === "cancelled") flags.push("CANCELLED_WHILE_OFFLINE");
      if (e.kind === "entry" && e.method !== "manual") {
        if (!e.plateConfirmed) flags.push("PLATE_NOT_CONFIRMED");
        if (e.deviceResult !== "VALID") flags.push(`ADMITTED_ON_${e.deviceResult}`);
      }
      if (r) {
        const s = this.db.sessions.find((x) => x.reservationId === r.id);
        if (e.kind === "entry") {
          if (!s) this.db.sessions.push({ id: uuid(), reservationId: r.id, state: "active", enteredAt: e.occurredAt, exitedAt: null });
          else flags.push(s.state === "active" ? "DUPLICATE_ENTRY" : "REENTRY_AFTER_EXIT");
        } else if (!s) flags.push("EXIT_WITHOUT_ENTRY");
        else if (s.state === "ended") flags.push("DUPLICATE_EXIT");
        else { s.state = "ended"; s.exitedAt = e.occurredAt; }
      }
      this.db.gateEvents.push({ id: e.id, kind: e.kind, method: e.method, passId: p?.id ?? null, flags, occurredAt: e.occurredAt, recordedOffline: e.recordedOffline, receivedAt: iso(new Date()) });
      return { id: e.id, outcome: "accepted", flags };
    });
    return { results };
  }
}

interface GateEventIn { id: string; kind: "entry" | "exit"; method: string; passId?: string; plate?: string; deviceResult: string; plateConfirmed: boolean; occurredAt: string; recordedOffline: boolean }

function notFound(message = "Not found."): never { throw new Fail(404, "NOT_FOUND", message); }
