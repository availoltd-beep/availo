import { useState } from "react";
import { BackBar, Button, Field, Shell } from "@availo/ui";
import { bpBand, bpProblem, normaliseNigerianMobile } from "@availo/shared";
import { useGate } from "../gate.js";
import { navigate } from "../router.js";

const TONE: Record<string, string> = { healthy: "ok", raised: "ok", above: "warn", high: "warn", very_high: "bad" };

/**
 * A free blood pressure check. The attendant enters what the monitor shows and reads the
 * result out. The reading goes to the person's Availo app only if they give their number,
 * and they decide there whether to keep it. This phone keeps no history of anyone's checks.
 */
export function BpCheck() {
  const g = useGate();
  const [step, setStep] = useState<"enter" | "result" | "saved">("enter");
  const [sys, setSys] = useState("");
  const [dia, setDia] = useState("");
  const [pulse, setPulse] = useState("");
  const [mobile, setMobile] = useState("");
  const [error, setError] = useState<string>();
  const [mobileError, setMobileError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const digits = (v: string) => v.replace(/\D/g, "").slice(0, 3);
  const n = { s: Number(sys), d: Number(dia), p: pulse ? Number(pulse) : null };
  const band = step !== "enter" ? bpBand(n.s, n.d) : null;

  function show(e: React.FormEvent) {
    e.preventDefault();
    const problem = bpProblem(n.s, n.d, n.p);
    setError(problem ?? undefined);
    if (!problem) setStep("result");
  }

  async function save() {
    let offerTo: string | null = null;
    if (mobile.trim()) {
      const m = normaliseNigerianMobile(/^[789][01]/.test(mobile.replace(/\s/g, "")) ? `+234${mobile.replace(/\s/g, "")}` : mobile);
      if (!m.ok) { setMobileError("Enter their Nigerian mobile number, or leave it empty."); return; }
      offerTo = m.e164;
    }
    setBusy(true);
    try {
      await g.device.client.recordBpCheck({ systolic: n.s, diastolic: n.d, pulse: n.p, offerTo });
      g.bump();
      void g.sync();
      setMobile("");
      setStep("saved");
    } finally { setBusy(false); }
  }

  function again() { setSys(""); setDia(""); setPulse(""); setMobile(""); setError(undefined); setMobileError(undefined); setStep("enter"); }

  return (
    <Shell>
      <BackBar title="Free BP check" onBack={() => navigate("/")} />
      {step === "enter" ? (
        <form className="av-main" onSubmit={show} noValidate>
          <p className="av-note">Seat them, feet flat, arm resting at chest height. Wait five quiet minutes, then take the reading.</p>
          <div className="av-bp-pair">
            <Field label="Top number" big inputMode="numeric" autoComplete="off" value={sys} onChange={(e) => setSys(digits(e.target.value))} placeholder="120" hint="Systolic" />
            <span className="av-bp-slash" aria-hidden="true">/</span>
            <Field label="Bottom number" big inputMode="numeric" autoComplete="off" value={dia} onChange={(e) => setDia(digits(e.target.value))} placeholder="80" hint="Diastolic" />
          </div>
          <Field label="Pulse (optional)" inputMode="numeric" autoComplete="off" value={pulse} onChange={(e) => setPulse(digits(e.target.value))} error={error} />
          <div className="av-spacer" />
          <Button type="submit" large disabled={!sys || !dia}>Show result</Button>
        </form>
      ) : null}

      {step === "result" && band ? (
        <main className="av-main">
          <div className={`av-bp-result ${TONE[band.band]}`} role="status">
            <b>{n.s}/{n.d}</b><span>mmHg{n.p ? ` · pulse ${n.p}` : ""}</span>
            <strong>{band.label}</strong>
          </div>
          {band.urgent ? (
            <div className="av-banner bad" role="alert">Chest pain, breathlessness, weakness, numbness, or trouble speaking or seeing? <a href="tel:112">Call 112 now.</a></div>
          ) : null}
          <p className="av-note">{band.advice} This is a screening check, not a diagnosis.</p>
          <Field label="Their mobile number (optional)" prefix="+234" inputMode="tel" autoComplete="off" value={mobile} onChange={(e) => { setMobile(e.target.value); setMobileError(undefined); }} placeholder="803 000 0000" error={mobileError}
            hint="Only if they want it in their Availo app. They choose there whether to keep it. Nothing is sent by text." />
          <div className="av-spacer" />
          <Button large disabled={busy} onClick={() => void save()}>{mobile.trim() ? "Save and send to their app" : "Save reading"}</Button>
          <button type="button" className="av-link" onClick={() => setStep("enter")}>Change the numbers</button>
        </main>
      ) : null}

      {step === "saved" ? (
        <main className="av-main">
          <div className="av-banner ok" role="status">Reading saved{g.online ? "." : ". It sends when there is signal."}</div>
          <p className="av-note">If they gave a number and use the Availo app, the reading is waiting there for them to keep. You won&apos;t see it again on this phone.</p>
          <div className="av-spacer" />
          <Button large onClick={again}>Next check</Button>
          <button type="button" className="av-link" onClick={() => navigate("/")}>Back to the gate</button>
        </main>
      ) : null}
    </Shell>
  );
}
