import { useEffect, useState } from "react";
import { Icon, naira } from "@availo/ui";
import { api, type LocationRow } from "../api.js";
import { go, navigate } from "../router.js";

export const TYPE_LABEL: Record<string, string> = { open_field: "Open-field site", university: "University", hotel: "Hotel partner" };
export const POOL_LABEL: Record<string, string> = { campus: "Campus ring-fence", open: "Open", accessible: "Accessible" };

/** US-139: every location, its state and what it has today. */
export function Locations() {
  const [rows, setRows] = useState<LocationRow[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => { api<LocationRow[]>("GET", "/admin/locations").then(setRows).catch((e) => setError((e as Error).message)); }, []);

  const live = rows?.filter((r) => r.status === "live") ?? [];
  const bays = live.reduce((n, r) => n + r.pools.reduce((m, p) => m + p.capacity, 0), 0);
  const today = rows?.reduce((n, r) => n + r.bookingsToday, 0) ?? 0;

  return (
    <>
      <div className="cx-head">
        <div><h1>Locations</h1><p>Add a location here and it appears in the driver app and on its gate devices. Drafts stay hidden until they go live.</p></div>
        <a className="av-btn" href="/locations/new" onClick={go("/locations/new")}><Icon name="plus" size={18} />New location</a>
      </div>
      {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
      <div className="cx-stats">
        <div className="cx-stat"><b>{rows?.length ?? "–"}</b><span>Locations</span></div>
        <div className="cx-stat"><b>{rows ? live.length : "–"}</b><span>Live</span></div>
        <div className="cx-stat"><b>{rows ? bays : "–"}</b><span>Bays at live locations</span></div>
        <div className="cx-stat"><b>{rows ? today : "–"}</b><span>Bookings today</span></div>
      </div>
      <div className="cx-card" style={{ padding: 0 }}>
        <table className="cx-table cx-table-stack">
          <thead><tr><th>Location</th><th>Type</th><th>Status</th><th>Hours today</th><th style={{ textAlign: "right" }}>Bays</th><th style={{ textAlign: "right" }}>Rate</th><th style={{ textAlign: "right" }}>Gate devices</th><th style={{ textAlign: "right" }}>Today</th></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id} className="link" onClick={() => navigate(`/locations/${r.id}`)}>
                <td data-label="" className="cx-cell-name"><a className="name" href={`/locations/${r.id}`} onClick={go(`/locations/${r.id}`)} style={{ textDecoration: "none" }}>{r.name}</a><div className="muted">{r.property}{r.area ? ` · ${r.area}` : ""}</div></td>
                <td data-label="Type"><span className={`av-type ${r.profile}`}>{TYPE_LABEL[r.profile] ?? r.profileLabel}</span></td>
                <td data-label="Status"><span className={`cx-status ${r.status}`}>{r.status[0]!.toUpperCase() + r.status.slice(1)}</span></td>
                <td data-label="Hours today">{r.hours.length === 0 ? <span className="muted">Not set</span> : r.todayHours ?? <span className="muted">Closed</span>}</td>
                <td className="num" data-label="Bays">{r.pools.reduce((n, p) => n + p.capacity, 0)}</td>
                <td className="num" data-label="Rate">{r.tariff ? `${naira(r.tariff.hourlyRateKobo)}/h` : <span className="muted">Not set</span>}</td>
                <td className="num" data-label="Gate devices">{r.devices}</td>
                <td className="num" data-label="Today">{r.bookingsToday}</td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={8} className="muted">No locations yet.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
