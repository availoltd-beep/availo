import { pathToFileURL } from "node:url";
import pg from "pg";

/**
 * Seed (HLR §4.13 step 1, US-137): three locations, each on its own profile, plus
 * the drivers and an operations administrator for the console.
 *
 * - SCIAN National Secretariat: open-field, everyone pays at checkout; zones A (accessible), B and C.
 * - UNILAG Pilot Lot: university, staff and students pay from a wallet, guests at checkout.
 * - Hotel partner: public parking on released hotel capacity, pay at checkout, 24 hours.
 *
 * Every rate, hour and bay count here is a PLACEHOLDER, changed in the console, not in code.
 * The pilot rate is OD-04; SCIAN's site terms are OD-19; the hotel's details are to be confirmed.
 */
type Hours = Array<[weekday: number, opens: string, closes: string]>;
const monSat = (o: string, c: string): Hours => [1, 2, 3, 4, 5, 6].map((d) => [d, o, c]);
const everyDay = (o: string, c: string): Hours => [0, 1, 2, 3, 4, 5, 6].map((d) => [d, o, c]);

export const SEED = {
  locations: {
    scian: {
      property: { name: "Spinal Cord Injuries Association of Nigeria", kind: "private_property" },
      name: "SCIAN National Secretariat", slug: "scian", profile: "open_field", area: "Lagos",
      address: null, building: "National Secretariat grounds",
      directions: "Enter by the main gate. The attendant will direct you to your zone.",
      pools: { open: 18, accessible: 2 },
      zones: [
        { code: "A", label: "Zone A", serves: "accessible", bays: 2, direction: "Nearest the main building entrance, on the left." },
        { code: "B", label: "Zone B", serves: "open", bays: 10, direction: "Straight ahead from the gate." },
        { code: "C", label: "Zone C", serves: "open", bays: 8, direction: "Along the right-hand fence." },
      ],
      hours: monSat("07:00", "19:00"), rateKobo: 50_000n,
    },
    unilag: {
      property: { name: "University of Lagos", kind: "university" },
      name: "UNILAG Pilot Lot", slug: "unilag", profile: "university", area: "Akoka, Yaba",
      address: null, building: null, directions: null,
      pools: { campus: 12, open: 6, accessible: 2 },
      zones: [{ code: "P", label: "Pilot lot", serves: "open", bays: 20, direction: "All bays in the pilot lot." }],
      hours: monSat("06:00", "21:00"), rateKobo: 50_000n,
    },
    hotel: {
      property: { name: "Hotel partner (name to confirm)", kind: "hotel" },
      name: "Hotel partner car park", slug: "hotel", profile: "hotel", area: "Lagos",
      address: null, building: null, directions: "Use the public parking entrance, not the hotel guest entrance.",
      pools: { open: 15, accessible: 2 },
      zones: [
        { code: "P1", label: "Level P1", serves: "open", bays: 15, direction: "Public bays, ramp down from the entrance." },
        { code: "P1A", label: "Level P1 accessible", serves: "accessible", bays: 2, direction: "Beside the lift on P1." },
      ],
      hours: everyDay("00:00", "24:00"), rateKobo: 70_000n,
    },
  },
  /** The location the original sprint 1 and 2 tests book at. */
  defaultLocation: "unilag",
  // Kept for callers of the sprint 1 shape.
  property: "University of Lagos",
  lot: "UNILAG Pilot Lot",
  pools: { campus: 12, open: 6, accessible: 2 },
  placeholderRateKobo: 50_000n, // ₦500/hour — PLACEHOLDER pending OD-04
  drivers: [
    { name: "Adaeze Okafor", mobile: "+2348030000001", staffNo: "UNILAG-S-0001", plate: "LND123AB", balanceKobo: 500_000n },
    { name: "Tunde Bakare", mobile: "+2348030000002", staffNo: "UNILAG-S-0002", plate: "KJA456CD", balanceKobo: 300_000n },
    { name: "Ngozi Eze", mobile: "+2348030000003", staffNo: "UNILAG-S-0003", plate: "EKY789EF", balanceKobo: 100_000n },
  ],
  /** Sprint 2: a guest, who pays at checkout and has no wallet (US-131, US-134). */
  guests: [
    { name: "Chidi Nwosu", mobile: "+2348030000010", plate: "APP321GH" },
  ],
  /** Signs in to the console (US-139) with a username and password. Development and tests only. */
  admins: [
    { name: "Operations Admin", mobile: "+2348030000090", username: "admin", password: "availo-dev-password", role: "platform_admin" },
  ],
} as const;

/** scrypt hash of SEED.admins[0].password ("availo-dev-password"); this seed never runs in production. */
const DEV_ADMIN_PASSWORD_HASH = "scrypt$32768$8$1$1QIuVPEtNtTyEQHHWREbHQ$hcSdsUTsPMx5zM0bhP5o4Xwj1XpBFvKRv5oqCA3iPIE";

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export interface SeedResult {
  /** The UNILAG lot, where the seeded staff drivers book from their wallets. */
  lotId: string;
  locations: Record<keyof typeof SEED.locations, string>;
  adminId: string;
  users: Array<{ id: string; mobile: string; vehicleId: string }>;
  guests: Array<{ id: string; mobile: string; vehicleId: string }>;
}

export type SeedLocation = (typeof SEED.locations)[keyof typeof SEED.locations];

/** One location with its pools, zones, opening hours and placeholder tariff. Call inside a transaction. */
export async function insertLocation(client: pg.ClientBase, loc: SeedLocation, status: "draft" | "live"): Promise<string> {
  const { rows: [property] } = await client.query<{ id: string }>(
    "INSERT INTO property (name, kind) VALUES ($1, $2) RETURNING id", [loc.property.name, loc.property.kind]);
  const total = Object.values(loc.pools).reduce((n: number, v) => n + (v as number), 0);
  const { rows: [lot] } = await client.query<{ id: string }>(
    `INSERT INTO lot (property_id, name, slug, profile, status, area, address, building, gate_directions, total_bays, status_changed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now()) RETURNING id`,
    [property!.id, loc.name, loc.slug, loc.profile, status, loc.area, loc.address, loc.building, loc.directions, total]);
  for (const [kind, capacity] of Object.entries(loc.pools)) {
    await client.query("INSERT INTO capacity_pool (lot_id, kind, capacity) VALUES ($1, $2, $3)", [lot!.id, kind, capacity]);
  }
  for (const [i, z] of loc.zones.entries()) {
    await client.query(
      "INSERT INTO zone (lot_id, code, label, serves, bays, direction, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [lot!.id, z.code, z.label, z.serves, z.bays, z.direction, i]);
  }
  for (const [weekday, opens, closes] of loc.hours) {
    await client.query("INSERT INTO opening_hours (lot_id, weekday, opens_min, closes_min) VALUES ($1, $2, $3, $4)",
      [lot!.id, weekday, toMin(opens), toMin(closes)]);
  }
  await client.query(
    `INSERT INTO tariff (lot_id, hourly_rate_kobo, min_hours, max_hours, effective_from, created_by)
     VALUES ($1, $2, 1, 12, '2000-01-01', 'seed: placeholder rate pending OD-04')`,
    [lot!.id, loc.rateKobo.toString()]);
  return lot!.id;
}

export async function seed(client: pg.ClientBase): Promise<SeedResult> {
  const existing = await client.query("SELECT 1 FROM lot LIMIT 1");
  if (existing.rowCount) throw new Error("Refusing to seed: the database already has a lot.");

  await client.query("BEGIN");
  try {
    const locations = {} as SeedResult["locations"];
    for (const [key, loc] of Object.entries(SEED.locations) as Array<[keyof typeof SEED.locations, SeedLocation]>) {
      locations[key] = await insertLocation(client, loc, "live");
    }
    const { rows: [admin] } = await client.query<{ id: string }>(
      "INSERT INTO staff_account (mobile_e164, username, display_name, role, password_hash, password_set_at, created_by) VALUES ($1, $2, $3, $4, $5, now(), 'seed') RETURNING id",
      [SEED.admins[0].mobile, SEED.admins[0].username, SEED.admins[0].name, SEED.admins[0].role, DEV_ADMIN_PASSWORD_HASH]);

    const users: SeedResult["users"] = [];
    for (const d of SEED.drivers) {
      const { rows: [u] } = await client.query<{ id: string }>(
        `INSERT INTO app_user (mobile_e164, display_name, user_type, campus_identifier, verification_state, verified_at, verified_by)
         VALUES ($1, $2, 'staff', $3, 'verified', now(), 'seed') RETURNING id`,
        [d.mobile, d.name, d.staffNo]);
      const { rows: [v] } = await client.query<{ id: string }>(
        "INSERT INTO vehicle (user_id, plate_display, plate_normalised) VALUES ($1, $2, $2) RETURNING id", [u!.id, d.plate]);
      await client.query(
        `INSERT INTO wallet_entry (user_id, entry_type, amount_kobo, allocated_kobo, reference, actor)
         VALUES ($1, 'allocation', $2, $2, $3, 'seed')`,
        [u!.id, d.balanceKobo.toString(), `SEED-${d.staffNo}`]);
      users.push({ id: u!.id, mobile: d.mobile, vehicleId: v!.id });
    }
    const guests: SeedResult["guests"] = [];
    for (const g of SEED.guests) {
      const { rows: [u] } = await client.query<{ id: string }>(
        `INSERT INTO app_user (mobile_e164, display_name, user_type, verification_state, verified_at, verified_by)
         VALUES ($1, $2, 'guest', 'verified', now(), 'seed') RETURNING id`,
        [g.mobile, g.name]);
      const { rows: [v] } = await client.query<{ id: string }>(
        "INSERT INTO vehicle (user_id, plate_display, plate_normalised) VALUES ($1, $2, $2) RETURNING id", [u!.id, g.plate]);
      guests.push({ id: u!.id, mobile: g.mobile, vehicleId: v!.id });
    }
    await client.query("COMMIT");
    return { lotId: locations[SEED.defaultLocation], locations, adminId: admin!.id, users, guests };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

// Run directly (pnpm db:…). pathToFileURL keeps this true on Windows paths too.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const r = await seed(client);
    console.log(`Seeded ${Object.keys(r.locations).length} locations, ${r.users.length} staff drivers, ${r.guests.length} guest and an administrator (username ${SEED.admins[0].username}, password ${SEED.admins[0].password}).`);
  } finally {
    await client.end();
  }
}
