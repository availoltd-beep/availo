import { BrandBar, Chip, Icon, Shell, naira } from "@availo/ui";
import { session, type Lot } from "../api.js";
import { useLocations } from "../hooks.js";
import { local } from "../local.js";
import { navigate } from "../router.js";

const TYPE_LABEL: Record<string, string> = { open_field: "Open-field site", university: "University", hotel: "Hotel" };

function free(l: Lot): number {
  return l.pools.filter((p) => p.kind !== "accessible").reduce((n, p) => n + p.freeNow, 0);
}

/**
 * D0 · Choose a location (US-137). The driver's first screen: everything after
 * it is scoped to the location chosen here. It works before sign-in, and from the
 * phone's last copy when there is no signal.
 */
export function Locations({ changing }: { changing?: boolean }) {
  const locations = useLocations();
  const chosen = local.chosenId();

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
        {locations.error ? <div className="av-banner bad" role="alert">{locations.error}</div> : null}
        {!locations.data ? <p className="av-note">{locations.offline ? "Locations need a connection the first time." : "Loading locations…"}</p> : null}
        <div className="av-loc-list" role="list">
          {locations.data?.map((l) => {
            const paused = l.status !== "live";
            return (
              <button key={l.id} type="button" role="listitem" className="av-loc" onClick={() => pick(l)}
                aria-disabled={paused || undefined} aria-current={l.id === chosen || undefined}
                aria-label={`${l.name}${l.area ? `, ${l.area}` : ""}. ${paused ? "Not taking bookings right now." : `${free(l)} spaces free now.`}`}>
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
                  <span className={`av-type ${l.profile}`}>{TYPE_LABEL[l.profile] ?? l.profileLabel}</span>
                  <span><Icon name="clock" size={15} />{l.todayHours ?? "Closed today"}</span>
                  {l.tariff ? <span><Icon name="card" size={15} />{naira(l.tariff.hourlyRateKobo)}/hour</span> : null}
                  {l.pools.some((p) => p.kind === "accessible" && p.capacity > 0) ? <span><Icon name="access" size={15} />Accessible bays</span> : null}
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
