import { useEffect, useMemo, useState } from "react";
import { BackBar, Bays, Icon, Row, Shell, naira } from "@availo/ui";
import { api, ApiError, OfflineError, type Availability, type Booking } from "../api.js";
import { openHours, useLot, useMe } from "../hooks.js";
import { go, navigate } from "../router.js";
import { startCheckout } from "./Checkout.js";

const POOL_LABEL: Record<string, string> = { campus: "campus", open: "open", accessible: "accessible" };
/** Lagos is UTC+1 all year (no daylight saving), so a WAT wall-clock time maps to one fixed offset. */
function watDate(daysAhead: number): { y: number; m: number; d: number; weekday: number; label: string } {
  const lagos = new Date(Date.now() + 3_600_000 + daysAhead * 86_400_000);
  const y = lagos.getUTCFullYear(), m = lagos.getUTCMonth() + 1, d = lagos.getUTCDate();
  const label = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric" }).format(lagos);
  return { y, m, d, weekday: lagos.getUTCDay(), label };
}
const iso = (day: { y: number; m: number; d: number }, hour: number) =>
  `${day.y}-${String(day.m).padStart(2, "0")}-${String(day.d).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00+01:00`;

/**
 * D5 · Reserve hours (US-022). Shows only the capacity this driver may book,
 * the cost at the rate in force, the wallet before and after, and the terms,
 * before anything is confirmed. Capacity and payment commit together: from the
 * wallet at once, or at checkout behind a hold (US-134, US-135).
 * Start times follow the chosen location's opening hours (US-011); the server checks them again.
 */
export function Reserve() {
  const me = useMe();
  const lot = useLot();
  const days = useMemo(() => [0, 1, 2, 3].map(watDate), []);
  const nowWatHour = new Date(Date.now() + 3_600_000).getUTCHours();
  // Each day's possible start hours at this location: from opening to an hour before closing, and not in the past.
  const startsFor = (i: number): number[] => {
    const h = lot.data ? openHours(lot.data, days[i]!.weekday) : { from: 6, to: 22 };
    if (!h) return [];
    const first = i === 0 ? Math.max(h.from, nowWatHour + 1) : h.from;
    return Array.from({ length: Math.max(0, h.to - first) }, (_, k) => first + k);
  };
  // The choice survives a detour to top up (US-021: return to the booking afterwards), for this tab only.
  const saved = useMemo(() => { try { return JSON.parse(sessionStorage.getItem("av.reserve") ?? "null") as { dayIdx: number; startHour: number; hours: number } | null; } catch { return null; } }, []);
  const [dayChoice, setDayIdx] = useState<number | null>(saved?.dayIdx ?? null);
  const firstOpenDay = [0, 1, 2, 3].find((i) => startsFor(i).length > 0) ?? 0;
  const dayIdx = dayChoice !== null && startsFor(dayChoice).length > 0 ? dayChoice : firstOpenDay;
  const starts = startsFor(dayIdx);
  const [startHour, setStartHour] = useState(saved?.startHour ?? 9);
  const [wantHours, setHours] = useState(saved?.hours ?? 3);
  const [quote, setQuote] = useState<Availability | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const hour = starts.includes(startHour) ? startHour : (starts.find((h) => h >= 9) ?? starts[0] ?? 9);
  // A booking must end by closing time, unless the location is open round the clock.
  const close = lot.data ? openHours(lot.data, days[dayIdx]!.weekday)?.to ?? 24 : 24;
  const room = close >= 24 ? 99 : close - hour;
  const hours = Math.max(1, Math.min(wantHours, room));
  useEffect(() => { try { sessionStorage.setItem("av.reserve", JSON.stringify({ dayIdx, startHour: hour, hours })); } catch { /* ignore */ } }, [dayIdx, hour, hours]);
  const start = iso(days[dayIdx]!, hour);

  useEffect(() => {
    if (!lot.data) return;
    let live = true;
    setError(undefined);
    api<Availability>("GET", `/lots/${lot.data.id}/availability?start=${encodeURIComponent(start)}&hours=${hours}`)
      .then((q) => { if (live) setQuote(q); })
      .catch((e) => { if (live) setError(e instanceof OfflineError ? "Booking needs a connection." : (e as Error).message); });
    return () => { live = false; };
  }, [lot.data?.id, start, hours]);

  const vehicle = me.data?.vehicles[0];
  const pool = quote?.pools.find((p) => p.available > 0) ?? quote?.pools[0];
  const endHour = hour + hours;
  const short = quote?.balanceAfterKobo != null && BigInt(quote.balanceAfterKobo) < 0n;
  const shortfall = short ? -BigInt(quote!.balanceAfterKobo!) : 0n;
  const checkout = quote?.paymentPath === "checkout";
  const parking = quote ? BigInt(quote.amountKobo) - BigInt(quote.serviceFeeKobo) : 0n;
  const [shortBy, setShortBy] = useState<bigint>(0n);

  async function reserve() {
    if (!lot.data || !vehicle) return;
    setBusy(true);
    setError(undefined);
    try {
      if (checkout) {
        // US-135: the space is held while the driver pays on the provider's page.
        const holdId = await startCheckout({ lotId: lot.data.id, vehicleId: vehicle.id, start, hours }, key);
        navigate(`/checkout/${holdId}`);
        return;
      }
      const b = await api<Booking>("POST", "/reservations", { lotId: lot.data.id, vehicleId: vehicle.id, start, hours }, { idempotencyKey: key });
      navigate(`/pass/${b.id}`, true);
    } catch (e) {
      if (e instanceof ApiError && e.code === "INSUFFICIENT_BALANCE") setShortBy(BigInt(String(e.detail.shortfallKobo ?? 0)));
      else setError(e instanceof OfflineError ? "No connection. Nothing was booked or charged." : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // US-021: state the shortfall and offer the top-up in the same flow, returning here afterwards.
  const topUpBy = shortBy > 0n ? shortBy : shortfall;
  const topUpHref = `/wallet/top-up?amount=${topUpBy}&return=/reserve`;

  return (
    <Shell>
      <BackBar title="Reserve a space" onBack={() => navigate("/home")} />
      <main className="av-main">
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600 }}>
          <span style={{ display: "flex", color: "var(--muted)" }}><Icon name="pin-map" size={18} /></span>
          {lot.data?.name ?? ""}{pool ? ` · ${POOL_LABEL[pool.kind]} bay` : ""}
        </div>
        <fieldset className="av-fieldset">
          <legend>Day</legend>
          <div className="av-choice-grid" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
            {days.map((d, i) => (
              <button key={d.label} type="button" className="av-choice" aria-pressed={i === dayIdx} onClick={() => setDayIdx(i)} disabled={startsFor(i).length === 0}>
                <span className="day">{d.label}</span>
                {startsFor(i).length === 0 ? <span className="sub">Closed</span> : null}
              </button>
            ))}
          </div>
        </fieldset>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
          <div className="av-field">
            <label htmlFor="start" className="av-label">Arrive from</label>
            <div className="av-input big">
              <select id="start" value={hour} onChange={(e) => setStartHour(Number(e.target.value))}>
                {starts.map((h) => (
                  <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>
                ))}
              </select>
            </div>
          </div>
          <div className="av-field">
            <span className="av-label" id="hlabel">Hours</span>
            <div className="av-stepper" role="group" aria-labelledby="hlabel">
              <button type="button" aria-label="One hour less" onClick={() => setHours(Math.max(quote?.minHours ?? 1, hours - 1))}><Icon name="minus" size={20} /></button>
              <output aria-live="polite">{hours}</output>
              <button type="button" aria-label="One hour more" onClick={() => setHours(Math.min(quote?.maxHours ?? 12, room, hours + 1))}><Icon name="plus" size={20} /></button>
            </div>
          </div>
        </div>
        <div className="av-card">
          <div className="av-row"><span style={{ color: "var(--ink)", fontWeight: 700 }}>{days[dayIdx]!.label} · {String(hour).padStart(2, "0")}:00–{String(endHour % 24).padStart(2, "0")}:00{endHour >= 24 ? " (next day)" : ""}</span><span /></div>
          {quote && pool ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 8 }}>
              <Bays total={pool.capacity} free={pool.available} small accessible={pool.kind === "accessible"} />
              <span style={{ fontSize: 14, color: "var(--muted)" }}>
                {pool.available} {POOL_LABEL[pool.kind]} {pool.available === 1 ? "bay" : "bays"} free for these hours
              </span>
            </div>
          ) : null}
          <div className="av-rule" />
          <Row label={`${hours} h × ${quote ? naira(quote.rateKobo) : "…"}`} value={quote ? naira(parking) : "…"} />
          {quote && BigInt(quote.serviceFeeKobo) > 0n ? <Row label="Service fee" value={naira(quote.serviceFeeKobo)} /> : null}
          {quote && (checkout || BigInt(quote.serviceFeeKobo) > 0n) ? <Row label="Total" value={naira(quote.amountKobo)} /> : null}
          {quote?.balanceBeforeKobo != null ? (
            <Row label="Wallet after booking" value={`${naira(quote.balanceBeforeKobo)} → ${naira(quote.balanceAfterKobo!)}`} />
          ) : null}
        </div>
        <div className="av-card">
          <div className="av-terms">
            <div><Icon name="exit" size={18} /><span>No refund if you leave before your time ends.</span></div>
            <div><Icon name="clock" size={18} /><span>Grace period and overstay charge: [to be set by the pilot operator].</span></div>
            <div><Icon name="calendar" size={18} /><span>Cancelling before you arrive: [policy to be set].</span></div>
          </div>
        </div>
        {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
        {(short || shortBy > 0n) && !error ? (
          <div className="av-banner warn" role="status">
            Your balance is {naira(topUpBy)} short for these hours.{" "}
            <a href={topUpHref} onClick={go(topUpHref)}>Top up {naira(topUpBy)}</a> and come straight back.
          </div>
        ) : null}
        <div className="av-spacer" />
        {short ? (
          <a className="av-btn" href={topUpHref} onClick={go(topUpHref)}><Icon name="wallet" color="currentColor" />Top up {naira(topUpBy)}</a>
        ) : (
          <button type="button" className="av-btn" onClick={reserve} disabled={busy || !quote || quote.available === 0 || !vehicle}>
            {busy ? (checkout ? "Holding your space…" : "Reserving…")
              : quote?.available === 0 ? "Full for these hours"
              : checkout ? `Continue to pay · ${quote ? naira(quote.amountKobo) : ""}`
              : `Reserve · ${quote ? naira(quote.amountKobo) : ""}`}
          </button>
        )}
      </main>
    </Shell>
  );
}
