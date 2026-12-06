import { useEffect, useState } from "react";
import { api, download, type Enquiry, type EnquiryRow, type EnquiryStatus } from "../api.js";
import { go, navigate } from "../router.js";
import { useToast } from "../App.js";

export const PROPERTY_LABEL: Record<string, string> = {
  hotel: "Hotel", office: "Office or business", estate: "Residential estate", open_ground: "Open ground",
  university: "University or school", event_venue: "Event venue or church", other: "Other",
};
const STATUS_LABEL: Record<EnquiryStatus, string> = { new: "New", contacted: "Contacted", closed: "Closed" };
const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** "List your parking" enquiries from the website, newest first. */
export function Enquiries() {
  const [rows, setRows] = useState<EnquiryRow[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => { api<{ enquiries: EnquiryRow[] }>("GET", "/admin/enquiries").then((r) => setRows(r.enquiries)).catch((e) => setError((e as Error).message)); }, []);
  const fresh = rows?.filter((r) => r.status === "new").length ?? 0;
  return (
    <>
      <div className="cx-head">
        <div><h1>Parking enquiries</h1><p>Property owners who filled in "List your parking" on availosolutions.com. {rows ? `${fresh} new.` : ""}</p></div>
      </div>
      {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
      <div className="cx-card" style={{ padding: 0 }}>
        <table className="cx-table cx-table-stack">
          <thead><tr><th>Property</th><th>Type</th><th>Area</th><th style={{ textAlign: "right" }}>Spaces</th><th>Files</th><th>Received</th><th>Status</th></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id} className="link" onClick={() => navigate(`/enquiries/${r.id}`)}>
                <td data-label="" className="cx-cell-name"><a className="name" href={`/enquiries/${r.id}`} onClick={go(`/enquiries/${r.id}`)} style={{ textDecoration: "none" }}>{r.organisation}</a><div className="muted">{r.name} · {r.reference}</div></td>
                <td data-label="Type">{PROPERTY_LABEL[r.propertyType] ?? r.propertyType}</td>
                <td data-label="Area">{r.area}</td>
                <td className="num" data-label="Spaces">{r.spaces ?? <span className="muted">–</span>}</td>
                <td data-label="Files">{r.attachments || <span className="muted">None</span>}</td>
                <td data-label="Received">{when(r.createdAt)}</td>
                <td data-label="Status"><span className={`cx-enq ${r.status}`}>{STATUS_LABEL[r.status]}</span></td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={7} className="muted">No enquiries yet. They appear here as soon as someone sends the form on the website.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function EnquiryScreen({ id }: { id: string }) {
  const [e, setE] = useState<Enquiry | null>(null);
  const [error, setError] = useState<string>();
  const [toast, say] = useToast();
  useEffect(() => { api<Enquiry>("GET", `/admin/enquiries/${id}`).then(setE).catch((x) => setError((x as Error).message)); }, [id]);

  async function setStatus(status: EnquiryStatus) {
    try { setE(await api<Enquiry>("POST", `/admin/enquiries/${id}/status`, { status })); say(`Marked ${STATUS_LABEL[status].toLowerCase()}`); }
    catch (x) { setError((x as Error).message); }
  }
  async function get(a: Enquiry["attachments"][number]) {
    try { await download(`/admin/enquiries/${id}/attachments/${a.id}`, a.filename); }
    catch (x) { setError((x as Error).message); }
  }

  if (!e) return error ? <div className="av-banner bad" role="alert">{error}</div> : null;
  const tel = e.mobile.replace(/\s/g, "");
  return (
    <>
      <div className="cx-head">
        <div>
          <div className="cx-crumb"><a href="/enquiries" onClick={go("/enquiries")}>Parking enquiries</a> /</div>
          <h1>{e.organisation}</h1>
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
            <dt>Name</dt><dd>{e.name}{e.role ? `, ${e.role}` : ""}</dd>
            <dt>Mobile</dt><dd><a href={`tel:${tel}`}>{e.mobile}</a></dd>
            <dt>Email</dt><dd>{e.email ? <a href={`mailto:${e.email}?subject=${encodeURIComponent(`Your Availo enquiry ${e.reference}`)}`}>{e.email}</a> : <span className="muted">Not given</span>}</dd>
          </dl>
          {e.statusChangedAt ? <p className="av-hint">Status last changed {when(e.statusChangedAt)}{e.statusChangedBy ? ` by ${e.statusChangedBy}` : ""}.</p> : null}
        </div>
        <div className="cx-card">
          <h2>Parking</h2>
          <dl className="cx-dl">
            <dt>Type</dt><dd>{PROPERTY_LABEL[e.propertyType] ?? e.propertyType}</dd>
            <dt>Area</dt><dd>{e.area}</dd>
            <dt>Address</dt><dd>{e.address ?? <span className="muted">Not given</span>}</dd>
            <dt>Spaces</dt><dd>{e.spaces ?? <span className="muted">Not given</span>}</dd>
            <dt>Usually free</dt><dd>{e.availability ?? <span className="muted">Not given</span>}</dd>
          </dl>
        </div>
      </div>
      {e.message ? <div className="cx-card"><h2>Message</h2><p className="cx-message">{e.message}</p></div> : null}
      <div className="cx-card">
        <h2>Photos and documents<small>each download is recorded</small></h2>
        {e.attachments.length === 0 ? <p className="av-note">No files attached.</p> : (
          <ul className="cx-files">
            {e.attachments.map((a) => (
              <li key={a.id}><span><strong>{a.filename}</strong><br /><span className="av-hint">{size(a.sizeBytes)}</span></span>
                <button type="button" className="av-btn outline" onClick={() => get(a)}>Download</button></li>
            ))}
          </ul>
        )}
      </div>
      {toast}
    </>
  );
}
