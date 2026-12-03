import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { BrandBar, Chip, Icon, Shell, displayPlate, watDay, watTime } from "@availo/ui";
import { fromBase64Url, qrText, STEP_SECONDS } from "@availo/pass";
import { api, OfflineError, type PassView } from "../api.js";
import { useLocations } from "../hooks.js";
import { local } from "../local.js";
import { go, navigate } from "../router.js";

/**
 * D6 · Pass (US-033, US-035). Renders from the phone's own copy when there is
 * no signal (NFR-OFF-06). The QR is recomputed on the phone every 30 seconds
 * from the pass's secret, so a screenshot goes stale (OD-13).
 */
export function Pass({ reservationId }: { reservationId: string }) {
  const [pass, setPass] = useState<PassView | null>(() => local.pass(reservationId));
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string>();
  const [svg, setSvg] = useState("");
  const locations = useLocations();

  useEffect(() => {
    api<PassView>("GET", `/reservations/${reservationId}/pass`)
      .then((p) => { local.savePass(reservationId, p); setPass(p); setOffline(false); })
      .catch((e) => { if (e instanceof OfflineError) setOffline(true); else setError((e as Error).message); });
  }, [reservationId]);

  useEffect(() => {
    if (!pass) return;
    const secret = fromBase64Url(pass.qr.totpSecret);
    if (!secret) return;
    let lastStep = -1;
    const render = () => {
      const step = Math.floor(Date.now() / 1000 / STEP_SECONDS);
      if (step === lastStep) return;
      lastStep = step;
      QRCode.toString(qrText(pass.qr.signedPart, secret, new Date()), { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#0E1A36", light: "#FFFFFF" } })
        .then(setSvg).catch(() => setSvg(""));
    };
    render();
    const t = setInterval(render, 1000);
    return () => clearInterval(t);
  }, [pass]);

  if (!pass) {
    return (
      <Shell>
        <BrandBar right={<a className="av-icon-btn" href="/home" aria-label="Close pass" onClick={go("/home")}><Icon name="close" size={24} /></a>} />
        <main className="av-main">
          <p className="av-note" role="status">{error ?? (offline ? "This pass hasn't been opened on this phone yet. Open it once with a connection and it will then work offline." : "Loading your pass…")}</p>
        </main>
      </Shell>
    );
  }

  const BAY: Record<string, string> = { campus: "Campus", open: "Open", accessible: "Accessible" };
  const bay = BAY[pass.pool ?? (pass.accessible ? "accessible" : "")];
  return (
    <Shell>
      <BrandBar right={<a className="av-icon-btn" href="/home" aria-label="Close pass" onClick={go("/home")}><Icon name="close" size={24} /></a>} />
      <main className="av-main tight" style={{ paddingBottom: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 className="av-h2 xl">Your pass</h2>
          {pass.status === "confirmed" ? <Chip tone="ok" icon="check">Confirmed</Chip> : <Chip tone="bad">{pass.status}</Chip>}
        </div>
        <section className="av-pass" aria-label="Parking pass">
          <div className="av-qr-frame">
            <div role="img" aria-label={`QR code for booking ${pass.reference}`} dangerouslySetInnerHTML={{ __html: svg }} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
            <div className="av-kicker" style={{ color: "var(--muted-on-dark)" }}>PIN</div>
            <div className="av-pin" aria-label={`PIN ${pass.pin.split("").join(" ")}`}>
              {pass.pin.split("").map((d, i) => <span key={i} aria-hidden="true">{d}</span>)}
            </div>
          </div>
          <div className="av-pass-grid">
            <div><span>Vehicle</span><span>{displayPlate(pass.plate)}</span></div>
            <div><span>Bay</span><span>{bay ?? "Any free bay"}</span></div>
            <div><span>Date</span><span>{watDay(pass.window.start)}</span></div>
            <div><span>Time</span><span>{watTime(pass.window.start)}–{watTime(pass.window.end)}</span></div>
          </div>
          <div className="refresh">{pass.reference} · the code changes every 30 seconds</div>
        </section>
        <div className="av-inline-note"><span style={{ display: "flex" }}><Icon name="offline" size={20} /></span>Show this at the gate. It works without signal.</div>
        {pass.earlyEntryMinutes > 0 ? <p className="av-note">You can enter from {early(pass.earlyEntryMinutes)} before your start. Your time still ends at {watTime(pass.window.end)}.</p> : null}
        <div className="av-loc-bar">
          <div className="where">
            <span style={{ display: "flex", color: "var(--muted)" }}><Icon name="pin-map" /></span>
            <span style={{ minWidth: 0 }}><strong>{pass.location?.name ?? pass.lot.name}</strong>{pass.location?.area ? <small>{pass.location.area}</small> : null}</span>
          </div>
        </div>
        {(() => {
          const photo = locations.data?.find((l) => l.id === pass.lot.id)?.entrancePhotoUrl;
          const directions = pass.location?.gateDirections;
          return directions || photo ? (
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              {photo ? <img src={photo} alt="The gate entrance" className="av-photo" style={{ objectFit: "cover" }} /> : null}
              {directions ? <div style={{ fontSize: 14, lineHeight: 1.4 }}><strong>Entrance:</strong> {directions}</div> : null}
            </div>
          ) : null;
        })()}
        {pass.location?.zones.length ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="av-kicker">{pass.location.zones.length === 1 ? "Your zone" : "Park in one of these zones"}</div>
            {pass.location.zones.map((z) => (
              <div key={z.code} className={`av-zone${z.serves === "accessible" ? " access" : ""}`}><b>{z.code}</b><span><strong>{z.label}</strong>{z.direction ? <><br />{z.direction}</> : null}</span></div>
            ))}
            <p className="av-note" style={{ fontSize: 13 }}>The attendant at the gate will confirm where to park.</p>
          </div>
        ) : null}
        <div className="av-spacer" />
        <button type="button" className="av-btn outline small" onClick={() => navigate("/bookings")}>All bookings</button>
      </main>
    </Shell>
  );
}

/** "15 minutes", "1 hour", "1 hour 30 minutes", "12 hours". */
function early(min: number): string {
  const h = Math.floor(min / 60), m = min % 60;
  const hs = h ? `${h} hour${h === 1 ? "" : "s"}` : "";
  const ms = m ? `${m} minute${m === 1 ? "" : "s"}` : "";
  return [hs, ms].filter(Boolean).join(" ");
}
