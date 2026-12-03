import { useEffect, useState } from "react";
import { api, OfflineError, type Lot, type Me } from "./api.js";
import { local } from "./local.js";

/** Load from the API, falling back to what the phone last saw when there is no signal. */
export function useCached<T>(load: () => Promise<T>, cached: () => T | null, save: (v: T) => void, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(cached);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    load().then((v) => { if (live) { save(v); setData(v); setOffline(false); } })
      .catch((e) => { if (!live) return; if (e instanceof OfflineError) setOffline(true); else setError((e as Error).message); });
    return () => { live = false; };
  }, deps);
  return { data, offline, error };
}

export function useMe() {
  return useCached<Me>(() => api<Me>("GET", "/me"), local.me, local.saveMe);
}

/** Every live or paused location (US-137). Public: the driver picks before signing in. */
export function useLocations() {
  return useCached<Lot[]>(() => api<Lot[]>("GET", "/locations", undefined, { auth: false }), local.locations, local.saveLocations);
}

/** The location the driver chose. `data` is null until they choose one. */
export function useLot() {
  const all = useLocations();
  const id = local.chosenId();
  return { ...all, data: all.data?.find((l) => l.id === id) ?? null, chosenId: id };
}

/** Days a location is open, as WAT weekday → [first start hour, last end hour]. No hours set = open all day. */
export function openHours(lot: Lot, weekday: number): { from: number; to: number } | null {
  if (lot.hours.length === 0) return { from: 0, to: 24 };
  const h = lot.hours.find((x) => x.weekday === weekday);
  if (!h) return null;
  const m = (s: string) => Number(s.slice(0, 2)) + Number(s.slice(3, 5)) / 60;
  return { from: Math.ceil(m(h.opens)), to: Math.floor(m(h.closes)) };
}

/** Whether this driver pays from a wallet at this location. */
export function paysByWallet(lot: Lot | null, me: Me | null): boolean {
  return !!lot && !!me && me.hasWallet && lot.walletUserTypes.includes(me.userType);
}
