import { useState } from "react";
import { Button, Field } from "@availo/ui";
import { normaliseNigerianMobile } from "@availo/shared";
import { api, ApiError, session } from "../api.js";
import type { Admin } from "../App.js";

/** Console sign-in: mobile OTP for an operations or platform administrator. TOTP MFA is required before pilot go-live. */
export function SignIn({ onSignedIn }: { onSignedIn: (a: Admin) => void }) {
  const [mobile, setMobile] = useState("");
  const [e164, setE164] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    if (!e164) {
      const n = normaliseNigerianMobile(mobile.startsWith("0") || mobile.startsWith("+") ? mobile : `+234${mobile}`);
      if (!n.ok) { setError("Enter a Nigerian mobile number."); return; }
      setBusy(true);
      try {
        await api("POST", "/auth/otp/request", { mobile: n.e164 }).catch((err) => { if (!(err instanceof ApiError && err.code === "OTP_RESEND_TOO_SOON")) throw err; });
        setE164(n.e164);
      } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ accessToken: string; admin: Admin }>("POST", "/admin/auth/verify", { mobile: e164, code });
      session.save(r.accessToken);
      onSignedIn(r.admin);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="cx-signin cx">
      <form onSubmit={send} noValidate>
        <div className="cx-brand" style={{ padding: 0 }}><div className="av-mark" aria-hidden="true">A</div><div><b>Availo</b><small style={{ color: "var(--muted)" }}>Operations console</small></div></div>
        <h1>{e164 ? "Enter your code" : "Sign in"}</h1>
        {!e164 ? (
          <Field label="Mobile number" prefix="+234" inputMode="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="803 000 0000" />
        ) : (
          <Field label={`Code sent to ${e164}`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        )}
        {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
        <Button type="submit" disabled={busy}>{busy ? "Please wait…" : e164 ? "Sign in" : "Send code"}</Button>
        {e164 ? <button type="button" className="av-link" onClick={() => { setE164(null); setCode(""); }}>Use another number</button> : null}
      </form>
    </div>
  );
}
