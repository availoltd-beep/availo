import { useEffect, useState } from "react";
import { Field } from "@availo/ui";
import { api, ApiError, type Location, type Profile } from "../api.js";
import { go, navigate } from "../router.js";
import { POOL_LABEL } from "./Locations.js";

const KIND_FOR: Record<string, string> = { open_field: "private_property", university: "university", hotel: "hotel" };
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/** US-139: a new location starts as a draft. Capacity, zones, hours, rate and a gate device follow on its page. */
export function NewLocation() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [f, setF] = useState({ propertyName: "", name: "", slug: "", profile: "open_field", area: "", address: "", gateDirections: "" });
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Profile[]>("GET", "/admin/profiles").then(setProfiles).catch(() => undefined); }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const v = e.target.value;
    setF((x) => ({ ...x, [k]: v, ...(k === "name" && !slugTouched ? { slug: slugify(v) } : {}) }));
  };
  const profile = profiles.find((p) => p.code === f.profile);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(undefined); setErrors({});
    try {
      const l = await api<Location>("POST", "/admin/locations", { ...f, propertyKind: KIND_FOR[f.profile] ?? "private_property" });
      navigate(`/locations/${l.id}`, true);
    } catch (err) {
      if (err instanceof ApiError && Array.isArray(err.detail.fields)) setErrors(Object.fromEntries((err.detail.fields as Array<{ path: string; message: string }>).map((x) => [x.path, x.message])));
      else setError((err as Error).message);
    } finally { setBusy(false); }
  }

  return (
    <>
      <div className="cx-head"><div><div className="cx-crumb"><a href="/locations" onClick={go("/locations")}>Locations</a> /</div><h1>New location</h1><p>Saved as a draft. Drivers don&apos;t see it until you set it up and make it live.</p></div></div>
      <form className="cx-grid2" onSubmit={save} noValidate>
        <div className="cx-card">
          <h2>Type of location</h2>
          <p className="sub">The type decides which bays it can have, who can book and how they pay.</p>
          <div className="cx-check">
            {profiles.map((p) => (
              <label key={p.code} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: 12, border: `1.5px solid ${f.profile === p.code ? "var(--ink)" : "var(--card-border)"}`, borderRadius: 12, cursor: "pointer" }}>
                <input type="radio" name="profile" value={p.code} checked={f.profile === p.code} onChange={set("profile")} style={{ marginTop: 3 }} />
                <span><strong>{p.label}</strong><br /><span style={{ fontSize: 13, color: "var(--muted)" }}>
                  Bays: {p.allowedPools.map((k) => POOL_LABEL[k]).join(", ")}. {p.walletUserTypes.length ? `Staff and students pay from a wallet; guests at checkout.` : "Everyone pays at checkout."}
                </span></span>
              </label>
            ))}
          </div>
        </div>
        <div className="cx-card">
          <h2>Details</h2>
          <div className="cx-form">
            <div className="full"><Field label="Property or host" value={f.propertyName} onChange={set("propertyName")} error={errors.propertyName} hint="Who owns or hosts the site, e.g. the hotel's name." /></div>
            <div className="full"><Field label="Location name, as drivers see it" value={f.name} onChange={set("name")} error={errors.name} /></div>
            <Field label="Short name" value={f.slug} onChange={(e) => { setSlugTouched(true); set("slug")(e); }} error={errors.slug} hint="Letters, digits, hyphens." />
            <Field label="Area" value={f.area} onChange={set("area")} placeholder="e.g. Victoria Island" />
            <div className="full"><Field label="Address (optional)" value={f.address} onChange={set("address")} /></div>
            <div className="full av-field"><label className="av-label" htmlFor="dir">Directions to the gate (optional)</label>
              <textarea id="dir" value={f.gateDirections} onChange={set("gateDirections")} placeholder="Shown on the driver's pass." /></div>
          </div>
          {profile ? null : null}
          {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
          <div className="cx-actions"><button className="av-btn" type="submit" disabled={busy}>{busy ? "Saving…" : "Save draft"}</button>
            <a className="av-btn outline" href="/locations" onClick={go("/locations")}>Cancel</a></div>
        </div>
      </form>
    </>
  );
}
