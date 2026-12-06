/** The console's connection to the Availo API (/admin). */
const BASE = (import.meta.env.VITE_API_URL ?? "http://localhost:3000").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly detail: Record<string, unknown> = {}) { super(message); }
}

const KEY = "avc.token";
export const session = {
  get token() { try { return sessionStorage.getItem(KEY); } catch { return null; } },
  save(t: string) { try { sessionStorage.setItem(KEY, t); } catch { /* ignore */ } },
  clear() { try { sessionStorage.removeItem(KEY); } catch { /* ignore */ } },
};

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(BASE + path, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiError(0, "OFFLINE", "No connection. The console needs the internet; nothing was changed.");
  }
  const text = await r.text();
  const json = text ? JSON.parse(text) : {};
  if (!r.ok) {
    const { code, message, ...detail } = json.error ?? {};
    if (r.status === 401 && path.startsWith("/admin") && !path.startsWith("/admin/auth")) { session.clear(); window.dispatchEvent(new Event("avc:signed-out")); }
    throw new ApiError(r.status, code ?? "ERROR", message ?? "Something went wrong. Try again.", detail);
  }
  return json as T;
}

export type PoolKind = "campus" | "open" | "accessible";
export type Status = "draft" | "live" | "paused";
export interface Zone { code: string; label: string; serves: PoolKind; bays: number; direction: string | null }
export interface Location {
  id: string; slug: string; name: string; property: string; propertyKind: string; profile: string; profileLabel: string; status: Status;
  area: string | null; address: string | null; building: string | null; gateDirections: string | null; entrancePhotoUrl: string | null;
  gps: { lat: number; lng: number } | null; earlyEntryMinutes: number; holdMinutes: number; partnerShareBps: number | null;
  acceptedUserTypes: string[]; walletUserTypes: string[]; allowedPools: PoolKind[];
  hours: Array<{ weekday: number; day: string; opens: string; closes: string }>; todayHours: string | null; openNow: boolean;
  zones: Zone[]; pools: Array<{ kind: PoolKind; capacity: number; freeNow: number }>;
  tariff: { id: string; hourlyRateKobo: string; serviceFeeKobo: string; minHours: number; maxHours: number } | null;
}
export interface LocationRow extends Location { devices: number; attendants: number; bookingsToday: number }
export interface LocationDetail extends Location {
  readiness: string[];
  devices: Array<{ id: string; label: string; state: string; createdAt: string }>;
  attendants: Array<{ id: string; name: string; username: string | null; active: boolean; lastLoginAt: string | null }>;
  audit: Array<{ at: string; actor: string; action: string; before: unknown; after: unknown }>;
}
export interface Profile { code: string; label: string; allowedPools: PoolKind[]; acceptedUserTypes: string[]; walletUserTypes: string[] }

/** Downloads a file the console is allowed to see (an enquiry attachment) and saves it under its name. */
export async function download(path: string, filename: string): Promise<void> {
  let r: Response;
  try {
    r = await fetch(BASE + path, { headers: session.token ? { Authorization: `Bearer ${session.token}` } : {} });
  } catch {
    throw new ApiError(0, "OFFLINE", "No connection. The file wasn't downloaded.");
  }
  if (!r.ok) throw new ApiError(r.status, "ERROR", r.status === 401 ? "Sign in again to download this file." : "The file couldn't be downloaded. Try again.");
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export type EnquiryStatus = "new" | "contacted" | "closed";
export interface EnquiryRow {
  id: string; reference: string; name: string; organisation: string; propertyType: string; area: string;
  spaces: number | null; status: EnquiryStatus; createdAt: string; attachments: number;
}
export interface Enquiry extends Omit<EnquiryRow, "attachments"> {
  role: string | null; mobile: string; email: string | null; address: string | null; availability: string | null; message: string | null;
  statusChangedAt: string | null; statusChangedBy: string | null;
  attachments: Array<{ id: string; filename: string; contentType: string; sizeBytes: number }>;
}

export type TrainingCourse = "cpr_aed" | "road_crash" | "everyday" | "parents" | "bp_day";
export interface TrainingRow {
  id: string; reference: string; audience: "individual" | "group"; name: string; organisation: string | null; organisationType: string | null;
  people: number; courses: TrainingCourse[]; status: EnquiryStatus; createdAt: string;
}
export interface TrainingRequest extends TrainingRow {
  mobile: string; email: string | null; location: string | null; preferredMonth: string | null; message: string | null;
  statusChangedAt: string | null; statusChangedBy: string | null;
}
