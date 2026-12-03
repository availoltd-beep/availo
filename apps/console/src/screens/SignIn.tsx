import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Button, Field } from "@availo/ui";
import { normaliseNigerianMobile } from "@availo/shared";
import { api, ApiError, session } from "../api.js";
import type { Admin } from "../App.js";

type VerifyResult =
  | { accessToken: string; admin: Admin }
  | { status: "mfa_required"; mfaToken: string }
  | { status: "mfa_enrolment_required"; mfaToken: string; secret: string; otpauthUri: string };
type Mfa = { mfaToken: string; enrol: { secret: string; otpauthUri: string } | null };

/** Console sign-in: mobile OTP, then the code from the administrator's authenticator app (NFR-SEC-03). */
export function SignIn({ onSignedIn }: { onSignedIn: (a: Admin) => void }) {
  const [mobile, setMobile] = useState("");
  const [e164, setE164] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [mfa, setMfa] = useState<Mfa | null>(null);
  const [totp, setTotp] = useState("");
  const [qr, setQr] = useState<string>();

  useEffect(() => {
    if (!mfa?.enrol) { setQr(undefined); return; }
    QRCode.toDataURL(mfa.enrol.otpauthUri, { margin: 1, width: 200 }).then(setQr, () => setQr(undefined));
  }, [mfa]);

  async function second(e: React.FormEvent) {
    e.preventDefault();
    if (!mfa) return;
    setError(undefined);
    setBusy(true);
    try {
      const r = await api<{ accessToken: string; admin: Admin }>("POST", "/admin/auth/mfa", { mfaToken: mfa.mfaToken, code: totp });
      session.save(r.accessToken);
      onSignedIn(r.admin);
    } catch (err) {
      if (err instanceof ApiError && err.code === "MFA_EXPIRED") { setMfa(null); setE164(null); setCode(""); }
      setTotp("");
      setError((err as Error).message);
    } finally { setBusy(false); }
  }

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
      const r = await api<VerifyResult>("POST", "/admin/auth/verify", { mobile: e164, code });
      if ("accessToken" in r) { session.save(r.accessToken); onSignedIn(r.admin); return; }
      setMfa({ mfaToken: r.mfaToken, enrol: r.status === "mfa_enrolment_required" ? { secret: r.secret, otpauthUri: r.otpauthUri } : null });
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  if (mfa) {
    return (
      <div className="cx-signin cx">
        <form onSubmit={second} noValidate>
          <div className="cx-brand" style={{ padding: 0 }}><div className="av-mark" aria-hidden="true">A</div><div><b>Availo</b><small style={{ color: "var(--muted)" }}>Operations console</small></div></div>
          <h1>{mfa.enrol ? "Set up your authenticator" : "Authenticator code"}</h1>
          {mfa.enrol ? (
            <>
              <p>Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy or 1Password), then enter the 6-digit code it shows. You will need it every time you sign in.</p>
              {qr ? <img src={qr} width={200} height={200} alt="QR code for your authenticator app" style={{ alignSelf: "center" }} /> : null}
              <p style={{ fontSize: 13 }}>Can't scan? Enter this key: <code style={{ wordBreak: "break-all" }}>{mfa.enrol.secret.replace(/(.{4})/g, "$1 ").trim()}</code></p>
            </>
          ) : <p>Open your authenticator app and enter the current code for Availo console.</p>}
          <Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))} />
          {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
          <Button type="submit" disabled={busy || totp.length !== 6}>{busy ? "Please wait…" : mfa.enrol ? "Confirm and sign in" : "Sign in"}</Button>
          <button type="button" className="av-link" onClick={() => { setMfa(null); setE164(null); setCode(""); setTotp(""); setError(undefined); }}>Start again</button>
        </form>
      </div>
    );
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
