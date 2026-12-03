import { useEffect, useMemo, useState } from "react";
import { BrandBar, Chip, Icon, Shell, naira } from "@availo/ui";
import { session, type Lot } from "../api.js";
import { useLocations } from "../hooks.js";
import { local } from "../local.js";
import { navigate } from "../router.js";

const TYPE_LABEL: Record<string, string> = { open_field: "Open-field site", university: "University", hotel: "Hotel" };
const typeLabel = (l: Lot) => TYPE_LABEL[l.profile] ?? l.profileLabel;

type View = "list" | "details";
interface Filters { q: string; type: string | null; openNow: boolean; accessible: boolean }
const NO_FILTERS: Filters = { q: "", type: null, openNow: false, accessible: false };

function free(l: Lot): number {
  return l.pools.filter((p) => p.kind !== "accessible").reduce((n, p) => n + p.freeNow, 0);
}
const hasAccessible = (l: Lot) => l.pools.some((p) => p.kind === "accessible" && p.capacity > 0);

/** The view is a standing preference, kept on the phone; filters last for the visit. */
function readView(): View {
  try { return localStorage.getItem("av.loc.view") === "details" ? "details" : "list"; } catch { return "list"; }
}
function readFilters(): Filters {
  try { return { ...NO_FILTERS, ...(JSON.parse(sessionStorage.getItem("av.loc.filters") ?? "{}") as Partial<Filters>) }; } catch { return NO_FILTERS; }
}

/**
 * D0 · Choose a location (US-137). The driver's first screen: everything after
 * it is scoped to the location chosen here. It works before sign-in, and from the
 * phone's last copy when there is no signal. With many locations the driver can
 * search, filter by type, open now and accessible bays, and switch between a
 * compact list and detailed cards.
 */
export function Locations({ changing }: { changing?: boolean }) {
  const locations = useLocations();
  const chosen = local.chosenId();
  const [view, setView] = useState<View>(readView);
  const [f, setF] = useState<Filters>(readFilters);
  useEffect(() => { try { localStorage.setItem("av.loc.view", view); } catch { /* ignore */ } }, [view]);
  useEffect(() => { try { sessionStorage.setItem("av.loc.filters", JSON.stringify(f)); } catch { /* ignore */ } }, [f]);

  const all = locations.data ?? [];
  // Type chips only for the types actually on offer, in a fixed order.
  const types = useMemo(() => [...new Set(all.map((l) => l.profile))].sort((a, b) => typeLabel(all.find((l) => l.profile === a)!).localeCompare(typeLabel(all.find((l) => l.profile === b)!))), [all]);
  const q = f.q.trim().toLowerCase();
  const shown = all.filter((l) =>
    (!q || [l.name, l.area, l.property, l.address].some((s) => s?.toLowerCase().includes(q)))
    && (!f.type || l.profile === f.type)
    && (!f.openNow || l.openNow)
    && (!f.accessible || hasAccessible(l)));
  const filtered = q !== "" || f.type !== null || f.openNow || f.accessible;
  const set = (p: Partial<Filters>) => setF((x) => ({ ...x, ...p }));

  function pick(l: Lot) {
    if (l.status !== "live") return;
    local.choose(l.id);
    try { sessionStorage.removeItem("av.reserve"); } catch { /* ignore */ }
    navigate(session.signedIn ? "/home" : "/signin");
  }

  return (
    <Shell>
      <BrandBar right={locations.offline ? <Chip tone="status" icon="offline">Offline</Chip> : undefined} />
      {changing ? null : (
        <>
          <section className="av-hero">
            <h1>Your space, <em>booked</em> before you arrive.</h1>
            <p>Choose where you need to park.</p>
          </section>
          <div className="av-dashes" aria-hidden="true" />
        </>
      )}
      <main className="av-main">
        <h2 className="av-h2">{changing ? "Change location" : "Where are you parking?"}</h2>

        {all.length > 0 ? (
          <div className="av-loc-tools">
            <div className="av-input av-search">
              <span className="prefix" aria-hidden="true"><Icon name="search" size={18} /></span>
              <input type="search" aria-label="Search locations" placeholder="Search by name or area" value={f.q} onChange={(e) => set({ q: e.target.value })} />
            </div>
            <div className="av-filter-row" role="group" aria-label="Filter locations">
              <button type="button" className="av-filter" aria-pressed={f.openNow} onClick={() => set({ openNow: !f.openNow })}><Icon name="clock" size={14} />Open now</button>
              <button type="button" className="av-filter" aria-pressed={f.accessible} onClick={() => set({ accessible: !f.accessible })}><Icon name="access" size={14} />Accessible</button>
              {types.length > 1 ? types.map((t) => (
                <button key={t} type="button" className="av-filter" aria-pressed={f.type === t} onClick={() => set({ type: f.type === t ? null : t })}>
                  {typeLabel(all.find((l) => l.profile === t)!)}
                </button>
              )) : null}
            </div>
            <div className="av-loc-count">
              <span aria-live="polite">{filtered ? `${shown.length} of ${all.length} locations` : `${all.length} ${all.length === 1 ? "location" : "locations"}`}</span>
              {filtered ? <button type="button" className="av-link-btn" onClick={() => setF(NO_FILTERS)}>Clear</button> : null}
              <div className="av-seg" role="group" aria-label="View">
                <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}><Icon name="list" size={16} />List</button>
                <button type="button" aria-pressed={view === "details"} onClick={() => setView("details")}><Icon name="layers" size={16} />Details</button>
              </div>
            </div>
          </div>
        ) : null}

        {locations.error ? <div className="av-banner bad" role="alert">{locations.error}</div> : null}
        {!locations.data ? <p className="av-note">{locations.offline ? "Locations need a connection the first time." : "Loading locations…"}</p> : null}
        {locations.data && shown.length === 0 ? (
          <div className="av-card" style={{ alignItems: "center", textAlign: "center" }}>
            <p className="av-note">No locations match {q ? <>&ldquo;{f.q.trim()}&rdquo;</> : "these filters"}.</p>
            <button type="button" className="av-btn outline small" onClick={() => setF(NO_FILTERS)}>Clear filters</button>
          </div>
        ) : null}

        <div className={view === "list" ? "av-loc-rows" : "av-loc-list"} role="list">
          {shown.map((l) => {
            const paused = l.status !== "live";
            const label = `${l.name}${l.area ? `, ${l.area}` : ""}. ${typeLabel(l)}. ${paused ? "Not taking bookings right now." : `${free(l)} spaces free now.`}`;
            const common = {
              type: "button" as const, role: "listitem", onClick: () => pick(l),
              "aria-disabled": paused || undefined, "aria-current": l.id === chosen || undefined, "aria-label": label,
            };
            return view === "list" ? (
              <button key={l.id} {...common} className="av-loc-row">
                <span className="main">
                  <span className="name">{l.name}</span>
                  <span className="sub">{[l.area, typeLabel(l), l.todayHours ?? "Closed today"].filter(Boolean).join(" · ")}</span>
                </span>
                {paused ? <Chip tone="warn">Paused</Chip> : <span className="free"><b>{free(l)}</b><small>free</small></span>}
                <Icon name="forward" size={18} />
              </button>
            ) : (
              <button key={l.id} {...common} className="av-loc">
                <div className="top">
                  <div>
                    <div className="name">{l.name}</div>
                    {l.area ? <div className="area">{l.area}</div> : null}
                  </div>
                  {paused ? <Chip tone="warn">Paused</Chip> : (
                    <div className="free"><b>{free(l)}</b><small>free now</small></div>
                  )}
                </div>
                <div className="meta">
                  <span className={`av-type ${l.profile}`}>{typeLabel(l)}</span>
                  <span><Icon name="clock" size={15} />{l.todayHours ?? "Closed today"}</span>
                  {l.tariff ? <span><Icon name="card" size={15} />{naira(l.tariff.hourlyRateKobo)}/hour</span> : null}
                  {hasAccessible(l) ? <span><Icon name="access" size={15} />Accessible bays</span> : null}
                </div>
              </button>
            );
          })}
        </div>
        {session.signedIn ? null : (
          <p className="av-note" style={{ textAlign: "center", fontSize: 13 }}>You&apos;ll sign in with your mobile number after choosing.</p>
        )}
      </main>
    </Shell>
  );
}
