import { useState } from "react";
import { BrandBar, Button, Field, Shell } from "@availo/ui";
import { NetworkError } from "@availo/gate-client";
import type { Device } from "../device.js";

/** First run: enrol this phone with the one-time code from operations, then sign in with the username and password set in the console. */
export function Setup({ device, onReady }: { device: Device; onReady: () => void }) {
  const [step, setStep] = useState<"enrol" | "signin">(device.enrolled ? "signin" : "enrol");
  const [enrolCode, setEnrolCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try { await fn(); } catch (e) { setError(e instanceof NetworkError ? "No connection. Signing in needs signal once." : (e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Shell>
      <BrandBar gate />
      <div className="av-dashes" aria-hidden="true" />
      {step === "enrol" ? (
        <form className="av-main" onSubmit={(e) => { e.preventDefault(); void run(async () => { await device.enrol(enrolCode); setStep("signin"); }); }}>
          <h2 className="av-h2 xl">Set up this gate phone</h2>
          <p className="av-note">Enter the enrolment code from the operations team. It works once.</p>
          <Field label="Enrolment code" big autoCapitalize="characters" autoComplete="off" value={enrolCode} onChange={(e) => setEnrolCode(e.target.value)} error={error} placeholder="XXXXX-XXXXX" />
          <div className="av-spacer" />
          <Button type="submit" large disabled={busy}>{busy ? "Enrolling…" : "Enrol phone"}</Button>
        </form>
      ) : (
        <form className="av-main" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            if (!username.trim() || !password) throw new Error("Enter your username and password.");
            await device.signIn(username, password);
            setPassword("");
            onReady();
          });
        }}>
          <h2 className="av-h2 xl">Attendant sign-in</h2>
          <p className="av-note">Use the username and password your supervisor gave you.</p>
          <Field label="Username" autoCapitalize="none" autoComplete="username" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
          <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={error} />
          <div className="av-spacer" />
          <Button type="submit" large disabled={busy}>{busy ? "Checking…" : "Sign in"}</Button>
        </form>
      )}
    </Shell>
  );
}
