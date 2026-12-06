import { useEffect, useState } from "react";
import { BrandBar, Chip, Icon, Pool, Shell, displayPlate, naira, watDay, watTime } from "@availo/ui";
import { api, OfflineError, type Availability, type Booking, type BpReadings } from "../api.js";
import { paysByWallet, useCached, useLot, useMe } from "../hooks.js";
import { local } from "../local.js";
import { go } from "../router.js";
import { DriverNav } from "./Nav.js";

const POOL_NAMES: Record<string, string> = { campus: "Campus bays", open: "Open bays", accessible: "Accessible bays" };

/**
 * D3 · Home for the chosen location (US-137): where, today's hours, the capacity this
 * driver can book now (US-022), the wallet where this location is paid from it (US-019),
 * and the next booking at any location.
 */
export function Home() {
  const me = useMe();
  const lot = useLot();
  const bookings = useCached<Booking[]>(() => api<Booking[]>("GET", "/reservations"), local.bookings, local.saveBookings);
  const [now, setNow] = useState<Availability | null>(null);
  const [nowOffline, setNowOffline] = useState(false);
  const [bpWaiting, setBpWaiting] = useState(0);
  useEffect(() => { api<BpReadings>("GET", "/me/bp-checks").then((r) => setBpWaiting(r.offered.length)).catch(() => undefined); }, []);

  useEffect(() => {
    if (!lot.data || lot.data.status !== "live" || !lot.data.openNow) { setNow(null); return; }
    const start = new Date(Math.ceil((Date.now() + 60_000) / 60_000) * 60_000).toISOString();
    api<Availability>("GET", `/lots/${lot.data.id}/availability?start=${encodeURIComponent(start)}&hours=1`)
      .then((a) => { setNow(a); setNowOffline(false); })
      .catch((e) => { if (e instanceof OfflineError) setNowOffline(true); });
  }, [lot.data?.id]);

  const first = me.data?.name.split(" ")[0];
  const next = bookings.data?.find((b) => b.upcoming && b.status === "confirmed");
  const accessible = lot.data?.pools.find((p) => p.kind === "accessible");
  const offline = me.offline || lot.offline || nowOffline;

  return (
    <Shell>
      <BrandBar right={offline ? <Chip tone="status" icon="offline">Offline</Chip> : undefined} />
      <main className="av-main tight">
        <div className="av-greeting">{greeting()}{first ? `, ${first}` : ""}</div>
        {bpWaiting ? (
          <a className="av-item" href="/health" onClick={go("/health")}>
            <span style={{ display: "flex", color: "var(--muted)" }}><Icon name="heart" /></span>
            <span className="main"><strong>{bpWaiting === 1 ? "Your blood pressure reading is ready" : `${bpWaiting} blood pressure readings are ready`}</strong><small>Choose whether to keep {bpWaiting === 1 ? "it" : "them"}</small></span>
            <Icon name="forward" size={18} />
          </a>
        ) : null}
        <div className="av-loc-bar">
          <div className="where">
            <span style={{ display: "flex", color: "var(--muted)" }}><Icon name="pin-map" /></span>
            <span style={{ minWidth: 0 }}>
              <strong>{lot.data?.name ?? "Choose a location"}</strong>
              <small>{lot.data ? `${lot.data.area ? lot.data.area + " · " : ""}${lot.data.todayHours ?? "Closed today"}` : ""}</small>
            </span>
          </div>
          <a href="/locations" onClick={go("/locations")} style={{ fontWeight: 700, fontSize: 14, whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 4px" }}>Change</a>
        </div>
        {paysByWallet(lot.data, me.data) && me.data?.walletBalanceKobo != null ? (
          <div className="av-wallet">
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <div className="av-kicker kicker">Wallet</div>
              <div className="amount">{naira(me.data.walletBalanceKobo)}</div>
            </div>
            <a className="av-btn" href="/wallet" onClick={go("/wallet")}>Details</a>
          </div>
        ) : null}
        <section className="av-card roomy" aria-labelledby="lot-name">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
            <div>
              <h2 id="lot-name" className="av-h2">Spaces now</h2>
              {lot.data?.building ? <div className="av-hint" style={{ fontSize: 14, marginTop: 2 }}>{lot.data.building}</div> : null}
            </div>
            <Chip>{lot.data?.openNow ? "Open" : "Closed"}</Chip>
          </div>
          {lot.data?.status === "paused" ? <div className="av-banner warn" role="status">This location is not taking bookings right now. Your existing passes still work.</div>
            : now ? now.pools.map((p) => (
            <Pool key={p.kind} name={POOL_NAMES[p.kind] ?? p.kind} total={p.capacity} free={p.available} accessible={p.kind === "accessible"} />
          )) : <p className="av-note">{nowOffline ? "Live availability needs a connection." : lot.data && !lot.data.openNow ? "Closed now. You can still book for when it opens." : "Checking availability…"}</p>}
          {accessible && !now?.pools.some((p) => p.kind === "accessible") ? (
            <div className="av-hint">{accessible.capacity} accessible bays are held for drivers verified for accessible parking.</div>
          ) : null}
        </section>
        {lot.data?.status === "paused" ? null : <a className="av-btn" href="/reserve" onClick={go("/reserve")}><Icon name="car" color="currentColor" />Reserve here</a>}
        {next ? (
          <a className="av-item" href={`/pass/${next.id}`} onClick={go(`/pass/${next.id}`)}>
            <span style={{ display: "flex", color: "var(--muted)" }}><Icon name="calendar" /></span>
            <span className="main">
              <strong>{watDay(next.window.start)} · {watTime(next.window.start)}–{watTime(next.window.end)}</strong>
              <small>{next.lot.name} · {displayPlate(next.plate)}</small>
            </span>
            <span style={{ fontSize: 14, fontWeight: 600 }}>View pass</span>
            <Icon name="forward" size={18} />
          </a>
        ) : null}
      </main>
      <DriverNav current="home" />
    </Shell>
  );
}

function greeting(): string {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hour12: false }).format(new Date()));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
