import { checkAvailability, convertHoldWithin, placeHold, reserve, type RejectReason, type ReservationStore } from "@availo/engine";
import { pinHash, publicKeyFor, qrText, signPass, toBase64Url, fromBase64Url, type GatePassEntry } from "@availo/pass";
import { normaliseNigerianMobile, normalisePlate } from "@availo/shared";
import { createStore, type Db } from "./store.js";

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
  VEHICLE_NOT_REGISTERED: [422, "Choose one of the vehicles registered to your account."],
  WALLET_PATH_NOT_AVAILABLE: [422, "Your bookings are paid at checkout, not from a wallet."],
  CHECKOUT_PATH_NOT_AVAILABLE: [422, "Your bookings are paid from your wallet. Top up if your balance is short."],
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
  attendant: { mobile: "+2348030000099", name: "Bola Gate" },
  drivers: [
    { name: "Adaeze Okafor", mobile: "+2348030000001", staffNo: "UNILAG-S-0001", plate: "LND123AB", credit: 500_000 },
    { name: "Tunde Bakare", mobile: "+2348030000002", staffNo: "UNILAG-S-0002", plate: "KJA456CD", credit: 300_000 },
    { name: "Ngozi Eze", mobile: "+2348030000003", staffNo: "UNILAG-S-0003", plate: "EKY789EF", credit: 100_000 },
  ],
  guest: { name: "Chidi Nwosu", mobile: "+2348030000010", plate: "APP321GH" },
};

/** The same lot, tariff and people as the development seed (packages/db/src/seed.ts). */
export function freshDb(): Db {
  const db: Db = {
    v: 2,
    keys: { privateKey: toBase64Url(crypto.getRandomValues(new Uint8Array(32))), keyId: 1 },
    property: { id: uuid(), name: "University of Lagos" },
    // Early entry is a per-lot setting (15 minutes at the pilot). The demo admits up to 12 hours early, so a
    // booking made now can be scanned now rather than at its start time.
    lot: { id: uuid(), name: "UNILAG Pilot Lot", earlyEntryMinutes: 720, holdMinutes: 10 },
    pools: [{ id: uuid(), kind: "campus", capacity: 12 }, { id: uuid(), kind: "open", capacity: 6 }, { id: uuid(), kind: "accessible", capacity: 2 }],
    tariff: { id: uuid(), rate: 50_000, fee: 0, minHours: 1, maxHours: 12 },
    rules: {
      staff: { walletEnabled: true, requiresId: true, label: "Staff number" },
      student: { walletEnabled: true, requiresId: true, label: "Matriculation number" },
      guest: { walletEnabled: false, requiresId: false, label: "" },
    },
    users: [], vehicles: [], wallet: [], reservations: [], holds: [], payments: [], provider: {}, passes: [], sessions: [], gateEvents: [],
    otps: {}, tokens: {}, attendants: [{ id: uuid(), ...DEMO.attendant }], devices: [{ id: uuid(), label: "Gate phone 1", code: DEMO.enrolmentCode, token: null }],
    sms: [], lastPassShown: null,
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
      const status = m === "POST" && /^\/(registrations|reservations|checkouts|top-ups)$/.test(p) ? 201 : p === "/auth/otp/request" ? 202 : 200;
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
    // ——— Gate ———
    if (m === "POST" && p === "/gate/devices/enrol") return this.enrol(String(b.enrolmentCode ?? ""));
    if (m === "POST" && p === "/gate/auth/verify") return this.attendantSignIn(String(b.mobile ?? ""), String(b.code ?? ""), h["x-gate-device"]);
    if (m === "GET" && p === "/gate/cache") { this.attendant(h); return this.gateCache(); }
    if (m === "POST" && p === "/gate/events") { this.attendant(h); return this.gateEvents((b.events ?? []) as GateEventIn[]); }
    // ——— Driver ———
    const user = this.driver(h);
    if (m === "GET" && p === "/me") return this.me(user);
    if (m === "GET" && p === "/lots") return this.lots();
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
      paymentPath: wallet ? "wallet" : "checkout",
    };
  }

  private balance(userId: string) { return this.db.wallet.filter((w) => w.userId === userId).reduce((n, w) => n + w.amount, 0); }

  private lots() {
    const l = this.db.lot;
    return [{
      id: l.id, name: l.name, property: this.db.property.name, building: null, gateDirections: null, entrancePhotoUrl: null,
      earlyEntryMinutes: l.earlyEntryMinutes, pools: [...this.db.pools].sort((a, c) => a.kind.localeCompare(c.kind)).map((p) => ({ kind: p.kind, capacity: p.capacity })),
    }];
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
        id: r.id, reference: r.reference, lot: { id: r.lotId, name: this.db.lot.name }, pool: this.pool(r.poolId).kind, status: r.status, plate: this.plate(r.vehicleId),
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
    this.sms(u.mobile, `Availo ${r.reference}: ${this.db.lot.name}, ${fmt.format(new Date(r.start))}–${end} WAT, ${this.plate(r.vehicleId)}. Gate PIN ${pin}. Pass: availo.app/passes/${r.reference}`);
  }

  private pass(u: Db["users"][number], reservationId: string) {
    const r = this.db.reservations.find((x) => x.id === reservationId && x.userId === u.id);
    if (!r) return notFound("No pass for that booking on your account.");
    this.issuePass(r.id);
    const p = this.db.passes.find((x) => x.reservationId === r.id)!;
    this.db.lastPassShown = p.id;
    return {
      passId: p.id, reference: r.reference, lot: { id: r.lotId, name: this.db.lot.name }, window: { start: r.start, end: r.end },
      earlyEntryMinutes: this.db.lot.earlyEntryMinutes, plate: this.plate(r.vehicleId), driverName: u.name,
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
      now: new Date(), holdMinutes: this.db.lot.holdMinutes,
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
          booking: r ? { id: r.id, reference: r.reference, lot: this.db.lot.name, window: { start: r.start, end: r.end } } : null,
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
    return { deviceId: d.id, deviceToken: d.token, lotId: this.db.lot.id };
  }

  private attendantSignIn(raw: string, code: string, deviceToken?: string) {
    const d = this.db.devices.find((x) => x.token && x.token === deviceToken);
    if (!d) throw new Fail(401, "DEVICE_NOT_ENROLLED", "Enrol this phone as a gate device first.");
    const mobile = this.mobile(raw);
    const a = this.db.attendants.find((x) => x.mobile === mobile);
    this.checkOtp(mobile, code);
    if (!a) throw new Fail(403, "NOT_AN_ATTENDANT", "This number isn't an attendant for this site.");
    const accessToken = `t.${hex(16)}`;
    this.db.tokens[accessToken] = { userId: a.id, kind: "attendant", deviceId: d.id, expiresAt: iso(new Date(Date.now() + 12 * 3_600_000)) };
    return { accessToken, expiresIn: 43_200, attendant: { id: a.id, name: a.name }, lotId: this.db.lot.id };
  }

  private attendant(h: Record<string, string>) {
    const t = this.db.tokens[(h.authorization ?? "").replace(/^Bearer /, "")];
    const d = this.db.devices.find((x) => x.token && x.token === h["x-gate-device"]);
    if (!t || t.kind !== "attendant" || !d || t.deviceId !== d.id) throw new Fail(401, "UNAUTHENTICATED", "Sign in again to sync.");
  }

  private gateCache() {
    const now = Date.now(), until = now + 24 * 3_600_000;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const pub = toBase64Url(publicKeyFor(fromBase64Url(this.db.keys.privateKey)!));
    const passes: GatePassEntry[] = [];
    for (const p of this.db.passes) {
      const r = this.db.reservations.find((x) => x.id === p.reservationId)!;
      const s = this.db.sessions.find((x) => x.reservationId === r.id);
      if (!((Date.parse(r.end) > now && Date.parse(r.start) < until) || s?.state === "active")) continue;
      passes.push({
        passId: p.id, lotId: r.lotId, reference: r.reference, driverName: this.db.users.find((u) => u.id === r.userId)!.name, plate: this.plate(r.vehicleId),
        start: r.start, end: r.end, earlyEntryMinutes: this.db.lot.earlyEntryMinutes, accessible: this.pool(r.poolId).kind === "accessible",
        status: r.status === "confirmed" ? "active" : "cancelled", totpSecret: p.totpSecret, pinHash: pinHash(salt, r.lotId, p.pin),
        onSite: s?.state === "active", exited: s?.state === "ended",
      });
    }
    return { lotId: this.db.lot.id, lotName: this.db.lot.name, pinSalt: toBase64Url(salt), generatedAt: iso(new Date(now)), validUntil: iso(new Date(until)), publicKeys: [{ keyId: this.db.keys.keyId, publicKey: pub }], passes };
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
