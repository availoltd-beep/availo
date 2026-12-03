import type { OpeningHours, SiteSnapshot, TimeWindow, UserType } from "./types.js";

const MIN_MS = 60_000;
const DAY_MIN = 1440;

/** The payment path a driver of this type uses at this location (US-016, US-134, US-137). */
export function paymentPathAt(site: SiteSnapshot, userType: UserType): "wallet" | "checkout" {
  return site.walletUserTypes.includes(userType) ? "wallet" : "checkout";
}

/**
 * Whether the whole window lies inside the location's opening hours (US-011).
 * Hours are per weekday in local time. Back-to-back open periods across midnight
 * (a 24-hour site) join, so a booking may run through midnight where the site is
 * open on both sides of it. A location with no hours set is open at all times.
 */
export function withinOpeningHours(site: Pick<SiteSnapshot, "hours" | "utcOffsetMinutes">, window: TimeWindow): boolean {
  if (site.hours.length === 0) return true;
  const byDay = new Map<number, OpeningHours>(site.hours.map((h) => [h.weekday, h]));
  // Work in local minutes since the epoch.
  const start = Math.floor(window.start.getTime() / MIN_MS) + site.utcOffsetMinutes;
  const end = Math.ceil(window.end.getTime() / MIN_MS) + site.utcOffsetMinutes;
  let cursor = start;
  while (cursor < end) {
    const dayIndex = Math.floor(cursor / DAY_MIN);
    const dayStart = dayIndex * DAY_MIN;
    const weekday = (((dayIndex + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
    const h = byDay.get(weekday);
    if (!h) return false;
    const opens = dayStart + h.opensMin;
    const closes = dayStart + h.closesMin;
    if (cursor < opens || cursor >= closes) return false;
    if (end <= closes) return true;
    // Runs past today's close: only allowed if today closes at midnight and tomorrow opens at midnight.
    if (h.closesMin !== DAY_MIN) return false;
    cursor = closes;
  }
  return true;
}
