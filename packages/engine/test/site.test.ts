/** Location rules (US-137, US-011) and the capacity-edit floor (US-023). Pure engine, no database. */
import { describe, expect, it } from "vitest";
import { minimumCapacity, paymentPathAt, withinOpeningHours, type Claim, type SiteSnapshot } from "../src/index.js";

// Times in WAT (UTC+1). 2030-01-07 is a Monday.
const wat = (day: number, hh: number, mm = 0) => new Date(Date.UTC(2030, 0, day, hh - 1, mm));
const win = (d1: number, h1: number, d2: number, h2: number) => ({ start: wat(d1, h1), end: wat(d2, h2) });

const site = (over: Partial<SiteSnapshot> = {}): SiteSnapshot => ({
  lotId: "L", status: "live", profile: "open_field",
  acceptedUserTypes: ["staff", "student", "guest"], walletUserTypes: [], hours: [], utcOffsetMinutes: 60, ...over,
});
const monSat = (opens: number, closes: number) => [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opensMin: opens * 60, closesMin: closes * 60 }));
const everyDay24 = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opensMin: 0, closesMin: 1440 }));

describe("paymentPathAt (US-137, US-016, US-134)", () => {
  it("pays from the wallet only where the location's profile says so", () => {
    const university = site({ profile: "university", walletUserTypes: ["staff", "student"] });
    expect(paymentPathAt(university, "staff")).toBe("wallet");
    expect(paymentPathAt(university, "guest")).toBe("checkout");
    expect(paymentPathAt(site(), "staff")).toBe("checkout"); // the same staff driver at an open-field site
  });
});

describe("withinOpeningHours (US-011)", () => {
  const scian = site({ hours: monSat(7, 19) });

  it("treats a location with no hours as always open", () => {
    expect(withinOpeningHours(site(), win(7, 2, 7, 5))).toBe(true);
  });

  it("accepts a window inside the day's hours, including one ending exactly at closing", () => {
    expect(withinOpeningHours(scian, win(7, 9, 7, 12))).toBe(true);
    expect(withinOpeningHours(scian, win(7, 7, 7, 19))).toBe(true);
  });

  it("refuses a window that starts before opening or runs past closing", () => {
    expect(withinOpeningHours(scian, win(7, 6, 7, 8))).toBe(false);
    expect(withinOpeningHours(scian, win(7, 18, 7, 20))).toBe(false);
  });

  it("refuses a day the location is closed", () => {
    expect(withinOpeningHours(scian, win(13, 10, 13, 11))).toBe(false); // Sunday
  });

  it("lets a booking run through midnight at a 24-hour site, but not where the site closes", () => {
    expect(withinOpeningHours(site({ hours: everyDay24 }), win(7, 22, 8, 3))).toBe(true);
    const lateClose = site({ hours: [{ weekday: 1, opensMin: 0, closesMin: 1440 }] });
    expect(withinOpeningHours(lateClose, win(7, 22, 8, 1))).toBe(false); // Tuesday has no hours
  });
});

describe("minimumCapacity (US-023, capacity edits)", () => {
  const now = wat(7, 8);
  const c = (h1: number, h2: number): Claim => ({ poolId: "p", window: win(7, h1, 7, h2) });

  it("is the peak of commitments from now on, ignoring the past", () => {
    expect(minimumCapacity([], now)).toBe(0);
    expect(minimumCapacity([c(5, 7), c(5, 7), c(5, 7)], now)).toBe(0);
    expect(minimumCapacity([c(9, 11), c(10, 12), c(10, 11), c(13, 14)], now)).toBe(3);
  });

  it("counts a booking already under way", () => {
    expect(minimumCapacity([c(7, 9), c(8, 10)], now)).toBe(2);
  });
});
