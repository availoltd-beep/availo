import { useEffect, useState } from "react";
import { BackBar, Shell, watDay, watTime } from "@availo/ui";
import { api, OfflineError, type BpReading, type BpReadings } from "../api.js";
import { navigate } from "../router.js";

const TONE: Record<string, string> = { healthy: "ok", raised: "ok", above: "warn", high: "warn", very_high: "bad" };

/**
 * Free blood pressure checks: a reading taken at an Availo car park waits here until the
 * driver keeps it or turns it down. Kept readings stay only on their account and can be
 * deleted at any time; a reading turned down or deleted keeps no link to them.
 */
export function Health() {
  const [data, setData] = useState<BpReadings | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    api<BpReadings>("GET", "/me/bp-checks").then(setData)
      .catch((e) => setError(e instanceof OfflineError ? "Your readings need a connection." : (e as Error).message));
  }, []);

  async function act(r: BpReading, keep: boolean) {
    if (!keep && !confirm(r.offerExpiresAt !== undefined && r.offerExpiresAt !== null ? "Don't keep this reading? It won't be linked to you." : "Delete this reading? It can't be brought back.")) return;
    setBusy(r.id); setError(undefined);
    try { setData(await api<BpReadings>(keep ? "POST" : "DELETE", keep ? `/me/bp-checks/${r.id}/keep` : `/me/bp-checks/${r.id}`)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  }

  return (
    <Shell>
      <BackBar title="Blood pressure" onBack={() => navigate("/account")} />
      <main className="av-main tight">
        {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
        {data?.offered.map((r) => (
          <section key={r.id} className="av-card" aria-label={`Reading from ${r.location}`}>
            <div className="av-hint">From {r.location} · {watDay(r.measuredAt)}, {watTime(r.measuredAt)}</div>
            <Reading r={r} />
            {r.urgent ? <div className="av-banner bad" role="alert">With chest pain, breathlessness, weakness, numbness or trouble speaking or seeing, <a href="tel:112">call 112 now</a>.</div> : null}
            <p className="av-note">{r.advice}</p>
            <p className="av-hint">Keep it to see your readings over time. Only you can see them, and you can delete them whenever you like.</p>
            <div className="av-btn-grid">
              <button type="button" className="av-btn" disabled={busy === r.id} onClick={() => void act(r, true)}>Keep it</button>
              <button type="button" className="av-btn outline" disabled={busy === r.id} onClick={() => void act(r, false)}>Don&apos;t keep</button>
            </div>
          </section>
        ))}

        <h2 className="av-h2">Your readings</h2>
        {data && data.kept.length === 0 ? (
          <p className="av-note">None yet. Ask the attendant for a free blood pressure check at Availo car parks showing the BP check sign, and give your number to see the reading here.</p>
        ) : null}
        {data?.kept.map((r) => (
          <div key={r.id} className="av-item">
            <span className="main">
              <strong>{r.systolic}/{r.diastolic}{r.pulse ? ` · pulse ${r.pulse}` : ""}</strong>
              <small>{r.label} · {watDay(r.measuredAt)} · {r.location}</small>
            </span>
            <button type="button" className="av-link" aria-label={`Delete the reading of ${r.systolic}/${r.diastolic} from ${watDay(r.measuredAt)}`} disabled={busy === r.id} onClick={() => void act(r, false)}>Delete</button>
          </div>
        ))}
        <p className="av-hint">A screening check, not a diagnosis. If you're worried about a reading, see a doctor, clinic or pharmacist.</p>
      </main>
    </Shell>
  );
}

function Reading({ r }: { r: BpReading }) {
  return (
    <div className={`av-bp-result ${TONE[r.band]}`}>
      <b>{r.systolic}/{r.diastolic}</b><span>mmHg{r.pulse ? ` · pulse ${r.pulse}` : ""}</span>
      <strong>{r.label}</strong>
    </div>
  );
}
