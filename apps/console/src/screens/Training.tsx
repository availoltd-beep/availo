import { useEffect, useState } from "react";
import { api, type EnquiryStatus, type TrainingRequest, type TrainingRow } from "../api.js";
import { go, navigate } from "../router.js";
import { useToast } from "../App.js";

export const COURSE_LABEL: Record<string, string> = {
  cpr_aed: "CPR and AED", road_crash: "Road crash first response", everyday: "Everyday first aid", parents: "First aid for parents", bp_day: "BP check day",
};
const ORG_LABEL: Record<string, string> = {
  government: "Government agency", company: "Company", school: "School", transport: "Transport union or fleet", health: "Health facility", community: "Religious or community group", other: "Other",
};
const STATUS_LABEL: Record<EnquiryStatus, string> = { new: "New", contacted: "Contacted", closed: "Closed" };
const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const month = (ym: string) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`));

/** Health Safety training requests from the website, newest first. */
export function TrainingRequests() {
  const [rows, setRows] = useState<TrainingRow[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => { api<{ requests: TrainingRow[] }>("GET", "/admin/training-enquiries").then((r) => setRows(r.requests)).catch((e) => setError((e as Error).message)); }, []);
  const fresh = rows?.filter((r) => r.status === "new").length ?? 0;
  return (
    <>
      <div className="cx-head">
        <div><h1>Training requests</h1><p>People and organisations asking for Health Safety courses on availosolutions.com. {rows ? `${fresh} new.` : ""}</p></div>
      </div>
      {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
      <div className="cx-card" style={{ padding: 0 }}>
        <table className="cx-table cx-table-stack">
          <thead><tr><th>Who</th><th>For</th><th>Courses</th><th style={{ textAlign: "right" }}>People</th><th>Received</th><th>Status</th></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id} className="link" onClick={() => navigate(`/training/${r.id}`)}>
                <td data-label="" className="cx-cell-name"><a className="name" href={`/training/${r.id}`} onClick={go(`/training/${r.id}`)} style={{ textDecoration: "none" }}>{r.organisation ?? r.name}</a><div className="muted">{r.organisation ? `${r.name} · ` : ""}{r.reference}</div></td>
                <td data-label="For">{r.audience === "group" ? (ORG_LABEL[r.organisationType ?? ""] ?? "Organisation") : "Themselves"}</td>
                <td data-label="Courses">{r.courses.map((c) => COURSE_LABEL[c] ?? c).join(", ")}</td>
                <td className="num" data-label="People">{r.people}</td>
                <td data-label="Received">{when(r.createdAt)}</td>
                <td data-label="Status"><span className={`cx-enq ${r.status}`}>{STATUS_LABEL[r.status]}</span></td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={6} className="muted">No requests yet. They appear here as soon as someone sends the form on the Health Safety page.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function TrainingScreen({ id }: { id: string }) {
  const [e, setE] = useState<TrainingRequest | null>(null);
  const [error, setError] = useState<string>();
  const [toast, say] = useToast();
  useEffect(() => { api<TrainingRequest>("GET", `/admin/training-enquiries/${id}`).then(setE).catch((x) => setError((x as Error).message)); }, [id]);

  async function setStatus(status: EnquiryStatus) {
    try { setE(await api<TrainingRequest>("POST", `/admin/training-enquiries/${id}/status`, { status })); say(`Marked ${STATUS_LABEL[status].toLowerCase()}`); }
    catch (x) { setError((x as Error).message); }
  }

  if (!e) return error ? <div className="av-banner bad" role="alert">{error}</div> : null;
  const tel = e.mobile.replace(/\s/g, "");
  const none = <span className="muted">Not given</span>;
  return (
    <>
      <div className="cx-head">
        <div>
          <div className="cx-crumb"><a href="/training" onClick={go("/training")}>Training requests</a> /</div>
          <h1>{e.organisation ?? e.name}</h1>
          <p><span className={`cx-enq ${e.status}`}>{STATUS_LABEL[e.status]}</span> {e.reference} · received {when(e.createdAt)}</p>
        </div>
        <div className="cx-actions">
          {e.status === "new" ? <button type="button" className="av-btn" onClick={() => setStatus("contacted")}>Mark contacted</button> : null}
          {e.status !== "closed" ? <button type="button" className="av-btn outline" onClick={() => setStatus("closed")}>Close</button>
            : <button type="button" className="av-btn outline" onClick={() => setStatus("new")}>Reopen</button>}
        </div>
      </div>
      {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
      <div className="cx-grid2">
        <div className="cx-card">
          <h2>Contact</h2>
          <dl className="cx-dl">
            <dt>Name</dt><dd>{e.name}</dd>
            <dt>Mobile</dt><dd><a href={`tel:${tel}`}>{e.mobile}</a></dd>
            <dt>Email</dt><dd>{e.email ? <a href={`mailto:${e.email}?subject=${encodeURIComponent(`Your Availo training request ${e.reference}`)}`}>{e.email}</a> : none}</dd>
            {e.audience === "group" ? <><dt>Organisation</dt><dd>{e.organisation}{e.organisationType ? `, ${ORG_LABEL[e.organisationType] ?? e.organisationType}` : ""}</dd></> : null}
          </dl>
          {e.statusChangedAt ? <p className="av-hint">Status last changed {when(e.statusChangedAt)}{e.statusChangedBy ? ` by ${e.statusChangedBy}` : ""}.</p> : null}
        </div>
        <div className="cx-card">
          <h2>Training</h2>
          <dl className="cx-dl">
            <dt>For</dt><dd>{e.audience === "group" ? "A group" : "Themselves (and family or friends)"}</dd>
            <dt>People</dt><dd>{e.people}</dd>
            <dt>Courses</dt><dd>{e.courses.map((c) => COURSE_LABEL[c] ?? c).join(", ")}</dd>
            <dt>Where</dt><dd>{e.location ?? none}</dd>
            <dt>When</dt><dd>{e.preferredMonth ? month(e.preferredMonth) : none}</dd>
          </dl>
        </div>
      </div>
      {e.message ? <div className="cx-card"><h2>Message</h2><p className="cx-message">{e.message}</p></div> : null}
      {toast}
    </>
  );
}
