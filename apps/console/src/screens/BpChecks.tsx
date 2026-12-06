import { useEffect, useState } from "react";
import { api } from "../api.js";

interface Row { id: string; name: string; checks: number; healthy: number; raised: number; high: number; veryHigh: number; kept: number }

/**
 * Free BP checks at the car parks, counted per location. No readings, names or numbers:
 * the console sees only what can go into a report for partners.
 */
export function BpChecks() {
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => { setRows(null); api<{ locations: Row[] }>("GET", `/admin/bp-checks?days=${days}`).then((r) => setRows(r.locations)).catch((e) => setError((e as Error).message)); }, [days]);
  const total = rows?.reduce((n, r) => n + r.checks, 0) ?? 0;
  const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");
  return (
    <>
      <div className="cx-head">
        <div><h1>BP checks</h1><p>Free blood pressure checks taken at the gate. Counts only: readings belong to the people who kept them.</p></div>
        <div className="cx-actions" role="group" aria-label="Period">
          {[7, 30, 90, 365].map((d) => (
            <button key={d} type="button" className={`av-btn${d === days ? "" : " outline"}`} aria-pressed={d === days} onClick={() => setDays(d)}>{d === 365 ? "Year" : `${d} days`}</button>
          ))}
        </div>
      </div>
      {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
      <div className="cx-card" style={{ padding: 0 }}>
        <table className="cx-table cx-table-stack">
          <thead><tr><th>Location</th><th style={{ textAlign: "right" }}>Checks</th><th style={{ textAlign: "right" }}>Healthy</th><th style={{ textAlign: "right" }}>Raised</th><th style={{ textAlign: "right" }}>High</th><th style={{ textAlign: "right" }}>Very high</th><th style={{ textAlign: "right" }}>Kept in app</th></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id}>
                <td data-label="" className="cx-cell-name"><span className="name">{r.name}</span></td>
                <td className="num" data-label="Checks">{r.checks}</td>
                <td className="num" data-label="Healthy">{r.healthy} <span className="muted">{pct(r.healthy, r.checks)}</span></td>
                <td className="num" data-label="Raised">{r.raised} <span className="muted">{pct(r.raised, r.checks)}</span></td>
                <td className="num" data-label="High">{r.high} <span className="muted">{pct(r.high, r.checks)}</span></td>
                <td className="num" data-label="Very high">{r.veryHigh} <span className="muted">{pct(r.veryHigh, r.checks)}</span></td>
                <td className="num" data-label="Kept in app">{r.kept}</td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={7} className="muted">No checks in this period. Attendants record them from Free BP check on the gate app.</td></tr> : null}
          </tbody>
        </table>
      </div>
      {rows && total ? <p className="av-hint">{total} checks in all. "Raised" covers slightly raised and above the healthy range.</p> : null}
    </>
  );
}
