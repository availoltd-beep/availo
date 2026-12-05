import { useEffect, useState } from "react";
import { Field, Icon, naira } from "@availo/ui";
import { api, ApiError, type LocationDetail, type PoolKind, type Zone } from "../api.js";
import { useToast } from "../App.js";
import { go } from "../router.js";
import { POOL_LABEL, TYPE_LABEL } from "./Locations.js";

type Tab = "overview" | "capacity" | "hours" | "details" | "gate" | "activity";
const TABS: Array<[Tab, string]> = [["overview", "Overview"], ["capacity", "Capacity and zones"], ["hours", "Hours and rate"], ["details", "Details"], ["gate", "Gate"], ["activity", "Activity"]];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEKDAY = [1, 2, 3, 4, 5, 6, 0];
const msg = (e: unknown) => (e as Error).message;

/** US-139: one location — readiness and status, capacity and zones, hours and rate, details, gate devices, audit. */
export function LocationScreen({ id }: { id: string }) {
  const [l, setL] = useState<LocationDetail | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [error, setError] = useState<string>();
  const [toast, say] = useToast();
  const load = () => api<LocationDetail>("GET", `/admin/locations/${id}`).then(setL).catch((e) => setError(msg(e)));
  useEffect(() => { void load(); }, [id]);
  const saved = (text: string) => { say(text); void load(); };

  if (!l) return error ? <div className="av-banner bad" role="alert">{error}</div> : <p className="av-note">Loading…</p>;
  return (
    <>
      <div className="cx-head">
        <div>
          <div className="cx-crumb"><a href="/locations" onClick={go("/locations")}>Locations</a> /</div>
          <h1>{l.name}</h1>
          <p style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <span className={`cx-status ${l.status}`}>{l.status[0]!.toUpperCase() + l.status.slice(1)}</span>
            <span className={`av-type ${l.profile}`}>{TYPE_LABEL[l.profile] ?? l.profileLabel}</span>
            <span>{l.property}{l.area ? ` · ${l.area}` : ""}</span>
          </p>
        </div>
        <StatusActions l={l} onDone={saved} />
      </div>
      <div className="cx-tabs" role="tablist">
        {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      {tab === "overview" ? <Overview l={l} goTo={setTab} /> : null}
      {tab === "capacity" ? <Capacity l={l} onSaved={saved} /> : null}
      {tab === "hours" ? <HoursAndRate l={l} onSaved={saved} /> : null}
      {tab === "details" ? <Details l={l} onSaved={saved} /> : null}
      {tab === "gate" ? <Gate l={l} onSaved={saved} /> : null}
      {tab === "activity" ? <Activity l={l} /> : null}
      {toast}
    </>
  );
}

function StatusActions({ l, onDone }: { l: LocationDetail; onDone: (m: string) => void }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function set(status: "live" | "paused", done: string) {
    if (status === "paused" && !confirm(`Pause ${l.name}? Drivers can't make new bookings; passes already issued still work at the gate.`)) return;
    setBusy(true); setError(undefined);
    try { await api("POST", `/admin/locations/${l.id}/status`, { status }); onDone(done); } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
      <div className="cx-actions">
        {l.status === "draft" ? <button className="av-btn" type="button" disabled={busy || l.readiness.length > 0} onClick={() => set("live", "Location is live")}><Icon name="play" size={16} />Go live</button> : null}
        {l.status === "live" ? <button className="av-btn outline cx-btn-danger" type="button" disabled={busy} onClick={() => set("paused", "Location paused")}><Icon name="pause" size={16} />Pause bookings</button> : null}
        {l.status === "paused" ? <button className="av-btn" type="button" disabled={busy || l.readiness.length > 0} onClick={() => set("live", "Bookings resumed")}><Icon name="play" size={16} />Resume bookings</button> : null}
      </div>
      {error ? <span className="av-error">{error}</span> : null}
    </div>
  );
}

function Overview({ l, goTo }: { l: LocationDetail; goTo: (t: Tab) => void }) {
  const checks: Array<[boolean, string, Tab]> = [
    [l.pools.some((p) => p.kind !== "accessible" && p.capacity > 0), "Bays set in a general pool", "capacity"],
    [l.zones.length > 0, "Zones for attendants to direct drivers", "capacity"],
    [l.hours.length > 0, "Opening hours", "hours"],
    [!!l.tariff, "Hourly rate", "hours"],
    [l.devices.some((d) => d.state !== "revoked"), "A gate device", "gate"],
  ];
  return (
    <div className="cx-grid2">
      <div className="cx-card">
        <h2>{l.status === "draft" ? "Ready to go live?" : "Set-up"}</h2>
        <div className="cx-check">
          {checks.map(([ok, label, t]) => (
            <div key={label}><span className={ok ? "ok" : "no"}><Icon name={ok ? "check" : "alert"} size={18} /></span>
              <span style={{ flexGrow: 1 }}>{label}</span>{ok ? null : <button type="button" className="av-link" style={{ minHeight: 0 }} onClick={() => goTo(t)}>Set up</button>}</div>
          ))}
        </div>
        {l.status === "draft" && l.readiness.length === 0 ? <div className="av-banner ok">Everything is in place. Use Go live when you are ready.</div> : null}
      </div>
      <div className="cx-card">
        <h2>Now</h2>
        <div className="cx-grid3">
          {l.pools.map((p) => <div key={p.kind} className="cx-stat" style={{ boxShadow: "none" }}><b>{p.freeNow}<span style={{ fontSize: 14, color: "var(--muted)", fontWeight: 600 }}> / {p.capacity}</span></b><span>{POOL_LABEL[p.kind]} free</span></div>)}
        </div>
        <div className="av-row"><span>Today</span><span>{l.hours.length === 0 ? "Hours not set" : l.todayHours ?? "Closed"}</span></div>
        <div className="av-row"><span>Rate</span><span>{l.tariff ? `${naira(l.tariff.hourlyRateKobo)} per hour, ${l.tariff.minHours}–${l.tariff.maxHours} h` : "Not set"}</span></div>
        <div className="av-row"><span>Who pays how</span><span>{l.walletUserTypes.length ? "Staff and students: wallet · Guests: checkout" : "Everyone: checkout"}</span></div>
        <div className="av-row"><span>Gate</span><span>{l.devices.filter((d) => d.state === "enrolled").length} enrolled · {l.attendants.filter((a) => a.active).length} attendants</span></div>
      </div>
    </div>
  );
}

function Capacity({ l, onSaved }: { l: LocationDetail; onSaved: (m: string) => void }) {
  const [caps, setCaps] = useState<Record<string, string>>(Object.fromEntries(l.pools.map((p) => [p.kind, String(p.capacity)])));
  const [poolErr, setPoolErr] = useState<Record<string, string>>({});
  const [zones, setZones] = useState<Zone[]>(l.zones);
  const [zoneErr, setZoneErr] = useState<string>();
  async function savePool(kind: PoolKind) {
    setPoolErr((x) => ({ ...x, [kind]: "" }));
    try { await api("PUT", `/admin/locations/${l.id}/pools/${kind}`, { capacity: Number(caps[kind]) }); onSaved(`${POOL_LABEL[kind]} bays saved`); }
    catch (e) { setPoolErr((x) => ({ ...x, [kind]: msg(e) })); }
  }
  async function saveZones() {
    setZoneErr(undefined);
    try { await api("PUT", `/admin/locations/${l.id}/zones`, { zones: zones.map((z) => ({ ...z, bays: Number(z.bays) })) }); onSaved("Zones saved"); }
    catch (e) { setZoneErr(e instanceof ApiError && Array.isArray(e.detail.fields) ? "Check each zone has a code, a name and a number of bays." : msg(e)); }
  }
  const zoneTotal = zones.reduce((n, z) => n + Number(z.bays || 0), 0);
  const poolTotal = l.pools.reduce((n, p) => n + p.capacity, 0);
  return (
    <div className="cx-grid2" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.5fr)" }}>
      <div className="cx-card">
        <h2>Bays by pool</h2>
        <p className="sub">The hard cap per pool. You can&apos;t set fewer bays than are already booked at once; accessible bays are never shared with other pools.</p>
        {l.pools.map((p) => (
          <div key={p.kind} className="cx-pool">
            <span className="k">{POOL_LABEL[p.kind]}<small>{p.kind === "campus" ? "Staff and students first" : p.kind === "accessible" ? "Verified drivers only" : "Anyone who can book here"}</small></span>
            <div className="av-input"><input type="number" min={0} aria-label={`${POOL_LABEL[p.kind]} bays`} value={caps[p.kind] ?? ""} onChange={(e) => setCaps((c) => ({ ...c, [p.kind]: e.target.value }))} /></div>
            <button className="av-btn outline" type="button" disabled={String(p.capacity) === caps[p.kind]} onClick={() => savePool(p.kind)}>Save</button>
            {poolErr[p.kind] ? <div className="av-error" style={{ gridColumn: "1 / -1" }}>{poolErr[p.kind]}</div> : null}
          </div>
        ))}
        <div className="av-row"><span>Total</span><span>{poolTotal} bays</span></div>
      </div>
      <div className="cx-card">
        <h2>Zones<small>where attendants send drivers</small></h2>
        <div className="cx-zone-row cx-zone-head"><span>Code</span><span>Name</span><span>For</span><span>Bays</span><span>Directions</span><span /></div>
        {zones.map((z, i) => {
          const upd = (patch: Partial<Zone>) => setZones((zs) => zs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
          return (
            <div key={i} className="cx-zone-row">
              <input aria-label="Code" value={z.code} maxLength={8} onChange={(e) => upd({ code: e.target.value.toUpperCase() })} />
              <input aria-label="Name" value={z.label} onChange={(e) => upd({ label: e.target.value })} />
              <select aria-label="For" value={z.serves} onChange={(e) => upd({ serves: e.target.value as PoolKind })}>
                <option value="open">General bays</option>
                <option value="accessible">Accessible bays</option>
              </select>
              <input aria-label="Bays" type="number" min={0} value={z.bays} onChange={(e) => upd({ bays: Number(e.target.value) })} />
              <input aria-label="Directions" value={z.direction ?? ""} onChange={(e) => upd({ direction: e.target.value })} />
              <button type="button" className="cx-icon-btn" aria-label={`Remove zone ${z.code}`} onClick={() => setZones((zs) => zs.filter((_, j) => j !== i))}><Icon name="x" size={18} /></button>
            </div>
          );
        })}
        <div className="cx-actions" style={{ alignItems: "center" }}>
          <button type="button" className="av-btn outline" onClick={() => setZones((zs) => [...zs, { code: "", label: "", serves: "open", bays: 0, direction: "" }])}><Icon name="plus" size={16} />Add zone</button>
          <button type="button" className="av-btn" onClick={saveZones}>Save zones</button>
          <span className={zoneTotal === poolTotal ? "av-hint" : "av-hint bad"}>{zoneTotal} bays in zones · {poolTotal} in pools</span>
        </div>
        {zoneErr ? <div className="av-banner bad" role="alert">{zoneErr}</div> : null}
      </div>
    </div>
  );
}

function HoursAndRate({ l, onSaved }: { l: LocationDetail; onSaved: (m: string) => void }) {
  // A location with no hours yet starts at Monday–Saturday 07:00–19:00, ticked, for the administrator to adjust.
  const fresh = l.hours.length === 0;
  const init = Object.fromEntries(WEEKDAY.map((w) => { const h = l.hours.find((x) => x.weekday === w); return [w, { open: fresh ? w !== 0 : !!h, opens: h?.opens ?? "07:00", closes: h?.closes ?? "19:00" }]; }));
  const [hours, setHours] = useState<Record<number, { open: boolean; opens: string; closes: string }>>(init);
  const [hErr, setHErr] = useState<string>();
  const [rate, setRate] = useState({ naira: l.tariff ? String(Number(l.tariff.hourlyRateKobo) / 100) : "", fee: l.tariff ? String(Number(l.tariff.serviceFeeKobo) / 100) : "0", min: String(l.tariff?.minHours ?? 1), max: String(l.tariff?.maxHours ?? 12) });
  const [rErr, setRErr] = useState<string>();
  const allDay = () => setHours(Object.fromEntries(WEEKDAY.map((w) => [w, { open: true, opens: "00:00", closes: "24:00" }])));
  async function saveHours() {
    setHErr(undefined);
    try {
      await api("PUT", `/admin/locations/${l.id}/hours`, { hours: WEEKDAY.filter((w) => hours[w]!.open).map((w) => ({ weekday: w, opens: hours[w]!.opens, closes: hours[w]!.closes })) });
      onSaved("Opening hours saved");
    } catch (e) { setHErr(msg(e)); }
  }
  async function saveRate() {
    setRErr(undefined);
    const kobo = (s: string) => String(Math.round(Number(s) * 100));
    if (!(Number(rate.naira) >= 0) || rate.naira === "") { setRErr("Enter an hourly rate in naira."); return; }
    try {
      await api("POST", `/admin/locations/${l.id}/tariffs`, { hourlyRateKobo: kobo(rate.naira), serviceFeeKobo: kobo(rate.fee || "0"), minHours: Number(rate.min), maxHours: Number(rate.max) });
      onSaved("New rate in force");
    } catch (e) { setRErr(msg(e)); }
  }
  return (
    <div className="cx-grid2">
      <div className="cx-card">
        <h2>Opening hours<small>West Africa Time</small></h2>
        <p className="sub">Drivers can only book inside these hours. Bookings already made keep their times.</p>
        <div className="cx-hours">
          <span className="cx-zone-head">Day</span><span className="cx-zone-head">Open</span><span className="cx-zone-head">Opens</span><span className="cx-zone-head">Closes</span>
          {WEEKDAY.map((w, i) => {
            const h = hours[w]!;
            const upd = (p: Partial<typeof h>) => setHours((x) => ({ ...x, [w]: { ...x[w]!, ...p } }));
            return [
              <span key={`d${w}`} style={{ fontWeight: 600 }}>{DAYS[i]}</span>,
              <label key={`o${w}`}><input type="checkbox" checked={h.open} onChange={(e) => upd({ open: e.target.checked })} />{h.open ? "Open" : "Closed"}</label>,
              <input key={`a${w}`} aria-label={`${DAYS[i]} opens`} value={h.opens} disabled={!h.open} onChange={(e) => upd({ opens: e.target.value })} />,
              <input key={`b${w}`} aria-label={`${DAYS[i]} closes`} value={h.closes} disabled={!h.open} onChange={(e) => upd({ closes: e.target.value })} />,
            ];
          })}
        </div>
        <div className="cx-actions"><button className="av-btn" type="button" onClick={saveHours}>Save hours</button><button className="av-btn outline" type="button" onClick={allDay}>Open 24 hours, every day</button></div>
        {hErr ? <div className="av-banner bad" role="alert">{hErr}</div> : null}
      </div>
      <div className="cx-card">
        <h2>Rate</h2>
        <p className="sub">Saving adds a new rate from now. Every booking keeps the rate it was made at.</p>
        <div className="cx-form">
          <Field label="Per hour" prefix="₦" inputMode="decimal" value={rate.naira} onChange={(e) => setRate((r) => ({ ...r, naira: e.target.value }))} />
          <Field label="Service fee per booking" prefix="₦" inputMode="decimal" value={rate.fee} onChange={(e) => setRate((r) => ({ ...r, fee: e.target.value }))} />
          <Field label="Shortest booking (hours)" type="number" min={1} value={rate.min} onChange={(e) => setRate((r) => ({ ...r, min: e.target.value }))} />
          <Field label="Longest booking (hours)" type="number" min={1} value={rate.max} onChange={(e) => setRate((r) => ({ ...r, max: e.target.value }))} />
        </div>
        <div className="cx-actions"><button className="av-btn" type="button" onClick={saveRate}>Save rate</button></div>
        {rErr ? <div className="av-banner bad" role="alert">{rErr}</div> : null}
      </div>
    </div>
  );
}

function Details({ l, onSaved }: { l: LocationDetail; onSaved: (m: string) => void }) {
  const [f, setF] = useState({ name: l.name, area: l.area ?? "", address: l.address ?? "", building: l.building ?? "", gateDirections: l.gateDirections ?? "",
    entrancePhotoUrl: l.entrancePhotoUrl ?? "", earlyEntryMinutes: String(l.earlyEntryMinutes), holdMinutes: String(l.holdMinutes), partnerShare: l.partnerShareBps === null ? "" : String(l.partnerShareBps / 100) });
  const [error, setError] = useState<string>();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  async function save(e: React.FormEvent) {
    e.preventDefault(); setError(undefined);
    try {
      await api("PATCH", `/admin/locations/${l.id}`, {
        name: f.name, area: f.area, address: f.address, building: f.building, gateDirections: f.gateDirections, entrancePhotoUrl: f.entrancePhotoUrl,
        earlyEntryMinutes: Number(f.earlyEntryMinutes), holdMinutes: Number(f.holdMinutes),
        ...(l.profile === "hotel" ? { partnerShareBps: f.partnerShare === "" ? null : Math.round(Number(f.partnerShare) * 100) } : {}),
      });
      onSaved("Details saved");
    } catch (err) { setError(msg(err)); }
  }
  return (
    <form className="cx-card" onSubmit={save} noValidate>
      <h2>Details</h2>
      <div className="cx-form">
        <Field label="Name, as drivers see it" value={f.name} onChange={set("name")} />
        <Field label="Area" value={f.area} onChange={set("area")} />
        <Field label="Address" value={f.address} onChange={set("address")} />
        <Field label="Building or landmark" value={f.building} onChange={set("building")} />
        <div className="full av-field"><label className="av-label" htmlFor="gd">Directions to the gate</label><textarea id="gd" value={f.gateDirections} onChange={set("gateDirections")} /></div>
        <div className="full"><Field label="Entrance photo link" value={f.entrancePhotoUrl} onChange={set("entrancePhotoUrl")} hint="Shown on the driver's pass." /></div>
        <Field label="Early entry (minutes before start)" type="number" min={0} max={120} value={f.earlyEntryMinutes} onChange={set("earlyEntryMinutes")} />
        <Field label="Checkout hold (minutes)" type="number" min={2} max={60} value={f.holdMinutes} onChange={set("holdMinutes")} hint="How long a space is held while a driver pays." />
        {l.profile === "hotel" ? <Field label="Partner share (%)" inputMode="decimal" value={f.partnerShare} onChange={set("partnerShare")} hint="Recorded for settlement with the hotel." /> : null}
      </div>
      {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
      <div className="cx-actions"><button className="av-btn" type="submit">Save details</button></div>
    </form>
  );
}

function Gate({ l, onSaved }: { l: LocationDetail; onSaved: (m: string) => void }) {
  const [label, setLabel] = useState(`Gate phone ${l.devices.length + 1}`);
  const [code, setCode] = useState<string | null>(null);
  const [att, setAtt] = useState({ name: "", username: "", password: "" });
  const [shown, setShown] = useState<{ username: string; password: string } | null>(null);
  const [changing, setChanging] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<string>();
  async function enrol() {
    setError(undefined);
    try { const r = await api<{ enrolmentCode: string }>("POST", `/admin/locations/${l.id}/devices`, { label }); setCode(r.enrolmentCode); onSaved("Device added"); }
    catch (e) { setError(msg(e)); }
  }
  async function revoke(id: string, name: string) {
    const reason = prompt(`Revoke ${name}? It will delete its passes on next contact. Reason:`);
    if (!reason) return;
    try { await api("POST", `/admin/devices/${id}/revoke`, { reason }); onSaved("Device revoked"); } catch (e) { setError(msg(e)); }
  }
  // A readable password an administrator can read out or write down for the attendant.
  const generate = () => {
    const words = ["amber", "bay", "gate", "lagos", "navy", "pass", "zone", "kerb", "lane", "ramp", "space", "lot"];
    const pick = () => words[crypto.getRandomValues(new Uint32Array(1))[0]! % words.length];
    return `${pick()}-${pick()}-${1000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 9000)}-${pick()}`;
  };
  async function addAttendant(e: React.FormEvent) {
    e.preventDefault(); setError(undefined);
    if (!att.name.trim() || !att.username.trim() || att.password.length < 10) { setError("Give the attendant a name, a username, and a password of at least 10 characters."); return; }
    try {
      await api("POST", `/admin/locations/${l.id}/attendants`, att);
      setShown({ username: att.username.trim().toLowerCase(), password: att.password });
      setAtt({ name: "", username: "", password: "" });
      onSaved("Attendant added");
    } catch (err) { setError(msg(err)); }
  }
  async function savePassword(id: string, username: string | null) {
    setError(undefined);
    try {
      await api("POST", `/admin/attendants/${id}/password`, { password: newPassword });
      setShown({ username: username ?? "", password: newPassword });
      setChanging(null); setNewPassword(""); onSaved("Password changed");
    } catch (err) { setError(msg(err)); }
  }
  async function setActive(id: string, active: boolean) {
    setError(undefined);
    try { await api("POST", `/admin/attendants/${id}/${active ? "reactivate" : "deactivate"}`, {}); onSaved(active ? "Attendant switched back on" : "Attendant switched off"); }
    catch (err) { setError(msg(err)); }
  }
  return (
    <div className="cx-grid2">
      <div className="cx-card">
        <h2>Gate devices</h2>
        <p className="sub">Each phone is enrolled to this location only. It downloads this location&apos;s passes, zones and hours, and checks passes with no signal.</p>
        <table className="cx-table"><tbody>
          {l.devices.map((d) => (
            <tr key={d.id}><td className="name">{d.label}</td><td className="muted">{d.state}</td>
              <td style={{ textAlign: "right" }}>{d.state !== "revoked" ? <button type="button" className="av-link" style={{ minHeight: 0, color: "var(--bad)" }} onClick={() => revoke(d.id, d.label)}>Revoke</button> : null}</td></tr>
          ))}
          {l.devices.length === 0 ? <tr><td className="muted">No devices yet.</td></tr> : null}
        </tbody></table>
        <div style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
          <div style={{ flexGrow: 1 }}><Field label="New device name" value={label} onChange={(e) => setLabel(e.target.value)} /></div>
          <button type="button" className="av-btn" onClick={enrol}>Add device</button>
        </div>
        {code ? <div style={{ display: "flex", flexDirection: "column", gap: 6 }}><div className="cx-code">{code}</div>
          <span className="av-hint">Enter this code in the gate app on the phone. It works once, within 24 hours, and won&apos;t be shown again.</span></div> : null}
      </div>
      <form className="cx-card" onSubmit={addAttendant} noValidate>
        <h2>Attendants</h2>
        <p className="sub">Attendants sign in to the gate app with the username and password you set here, on a phone enrolled to this location.</p>
        <ul className="cx-accounts">
          {l.attendants.map((a) => (
            <li key={a.id} className={a.active ? undefined : "off"}>
              <div><b>{a.name}</b><span className="muted">{a.username ?? "No username"} · {a.active ? "active" : "switched off"}</span></div>
              {changing === a.id ? (
                <div className="cx-inline-form">
                  <Field label="New password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} hint="At least 10 characters." />
                  <div className="cx-actions">
                    <button type="button" className="av-btn outline" onClick={() => setNewPassword(generate())}>Suggest one</button>
                    <button type="button" className="av-btn" disabled={newPassword.length < 10} onClick={() => savePassword(a.id, a.username)}>Save</button>
                    <button type="button" className="av-link" onClick={() => { setChanging(null); setNewPassword(""); }}>Cancel</button>
                  </div>
                </div>
              ) : (
                <div className="cx-actions">
                  {a.active ? <button type="button" className="av-btn outline" onClick={() => { setChanging(a.id); setNewPassword(""); }}>Change password</button> : null}
                  <button type="button" className="av-btn outline" onClick={() => setActive(a.id, !a.active)}>{a.active ? "Switch off" : "Switch back on"}</button>
                </div>
              )}
            </li>
          ))}
          {l.attendants.length === 0 ? <li className="muted">No attendants yet.</li> : null}
        </ul>
        {shown ? (
          <div className="cx-link-card cx-card" role="status" style={{ boxShadow: "none" }}>
            <b>Give these to the attendant</b>
            <span>Username: <code>{shown.username}</code></span>
            <span>Password: <code>{shown.password}</code></span>
            <span className="av-hint">The password isn't shown again. They can't change it themselves; change it here if it's forgotten.</span>
            <button type="button" className="av-link" onClick={() => setShown(null)}>Done</button>
          </div>
        ) : null}
        <h3 className="cx-sub">Add an attendant</h3>
        <div className="cx-form">
          <Field label="Name" value={att.name} onChange={(e) => setAtt((x) => ({ ...x, name: e.target.value }))} />
          <Field label="Username" autoCapitalize="none" spellCheck={false} value={att.username} onChange={(e) => setAtt((x) => ({ ...x, username: e.target.value }))} hint="e.g. bola.gate" />
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
          <div style={{ flexGrow: 1 }}><Field label="Password" value={att.password} onChange={(e) => setAtt((x) => ({ ...x, password: e.target.value }))} hint="At least 10 characters." /></div>
          <button type="button" className="av-btn outline" onClick={() => setAtt((x) => ({ ...x, password: generate() }))}>Suggest one</button>
        </div>
        <div className="cx-actions"><button className="av-btn" type="submit">Add attendant</button></div>
        {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
      </form>
    </div>
  );
}

function Activity({ l }: { l: LocationDetail }) {
  const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const brief = (v: unknown) => (v === null || v === undefined ? "" : JSON.stringify(v));
  return (
    <div className="cx-card">
      <h2>Activity<small>every change, newest first; it can&apos;t be edited or deleted</small></h2>
      <div className="cx-audit">
        {l.audit.map((a, i) => (
          <div key={i}><span className="av-hint">{when(a.at)}</span><span><strong>{a.action}</strong><br /><span className="av-hint">{a.actor}</span></span>
            <code>{a.before !== null && a.before !== undefined ? `${brief(a.before)} → ` : ""}{brief(a.after)}</code></div>
        ))}
        {l.audit.length === 0 ? <p className="av-note">No changes recorded yet.</p> : null}
      </div>
    </div>
  );
}
