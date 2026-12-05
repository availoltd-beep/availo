import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { Button, Field } from "@availo/ui";
import { api, ApiError, session } from "../api.js";
import type { Admin } from "../App.js";

type LoginResult =
  | { accessToken: string; admin: Admin }
  | { status: "mfa_required"; mfaToken: string }
  | { status: "mfa_enrolment_required"; mfaToken: string; secret: string; otpauthUri: string };
type Mfa = { mfaToken: string; enrol: { secret: string; otpauthUri: string } | null };
type Mode = "signin" | "register" | "registered" | "forgot";
type FieldErrors = Record<string, string>;

function fieldErrors(err: unknown): FieldErrors {
  const fields = err instanceof ApiError ? (err.detail.fields as Array<{ path: string; message: string }> | undefined) : undefined;
  return Object.fromEntries((fields ?? []).map((f) => [f.path, f.message]));
}

export function Card({ title, children, onSubmit }: { title: string; children: ReactNode; onSubmit?: (e: FormEvent) => void }) {
  return (
    <div className="cx-signin cx">
      <form onSubmit={onSubmit ?? ((e) => e.preventDefault())} noValidate>
        <div className="cx-brand" style={{ padding: 0 }}><div className="av-mark" aria-hidden="true">A</div><div><b>Availo</b><small style={{ color: "var(--muted)" }}>Operations console</small></div></div>
        <h1>{title}</h1>
        {children}
      </form>
    </div>
  );
}

/**
 * Console sign-in: username and password, then the code from the administrator's authenticator
 * app (NFR-SEC-03). New people can ask for an account; a platform administrator approves it.
 */
export function SignIn({ onSignedIn }: { onSignedIn: (a: Admin) => void }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [mfa, setMfa] = useState<Mfa | null>(null);
  const [totp, setTotp] = useState("");
  const [qr, setQr] = useState<string>();

  useEffect(() => {
    if (!mfa?.enrol) { setQr(undefined); return; }
    QRCode.toDataURL(mfa.enrol.otpauthUri, { margin: 1, width: 200 }).then(setQr, () => setQr(undefined));
  }, [mfa]);

  const switchTo = (m: Mode) => { setMode(m); setError(undefined); setErrors({}); setPassword(""); setConfirm(""); };

  async function signIn(e: FormEvent) {
    e.preventDefault();
    const missing: FieldErrors = {};
    if (!username.trim()) missing.username = "Enter your username.";
    if (!password) missing.password = "Enter your password.";
    setErrors(missing); setError(undefined);
    if (Object.keys(missing).length) return;
    setBusy(true);
    try {
      const r = await api<LoginResult>("POST", "/admin/auth/login", { username, password });
      if ("accessToken" in r) { session.save(r.accessToken); onSignedIn(r.admin); return; }
      setPassword("");
      setMfa({ mfaToken: r.mfaToken, enrol: r.status === "mfa_enrolment_required" ? { secret: r.secret, otpauthUri: r.otpauthUri } : null });
    } catch (err) {
      setErrors(fieldErrors(err));
      setError((err as Error).message);
    } finally { setBusy(false); }
  }

  async function register(e: FormEvent) {
    e.preventDefault();
    const missing: FieldErrors = {};
    if (!name.trim()) missing.name = "Enter your name.";
    if (!username.trim()) missing.username = "Choose a username.";
    if (password.length < 10) missing.password = "Use at least 10 characters.";
    if (confirm !== password) missing.confirm = "The two passwords don't match.";
    setErrors(missing); setError(undefined);
    if (Object.keys(missing).length) return;
    setBusy(true);
    try {
      await api("POST", "/admin/auth/register", { name, username, email, password });
      switchTo("registered");
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(err instanceof ApiError && err.detail.fields ? undefined : (err as Error).message);
    } finally { setBusy(false); }
  }

  async function second(e: FormEvent) {
    e.preventDefault();
    if (!mfa) return;
    setError(undefined);
    setBusy(true);
    try {
      const r = await api<{ accessToken: string; admin: Admin }>("POST", "/admin/auth/mfa", { mfaToken: mfa.mfaToken, code: totp });
      session.save(r.accessToken);
      onSignedIn(r.admin);
    } catch (err) {
      if (err instanceof ApiError && err.code === "MFA_EXPIRED") setMfa(null);
      setTotp("");
      setError((err as Error).message);
    } finally { setBusy(false); }
  }

  if (mfa) {
    return (
      <Card title={mfa.enrol ? "Set up your authenticator" : "Authenticator code"} onSubmit={second}>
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
        <button type="button" className="av-link" onClick={() => { setMfa(null); setTotp(""); setError(undefined); }}>Start again</button>
      </Card>
    );
  }

  if (mode === "registered") {
    return (
      <Card title="Account requested">
        <p>Your account <b>{username.trim().toLowerCase()}</b> is waiting for a platform administrator to approve it. Once it's approved, sign in with your username and password.</p>
        <Button type="button" onClick={() => switchTo("signin")}>Back to sign in</Button>
      </Card>
    );
  }

  if (mode === "forgot") {
    return (
      <Card title="Forgot your password?">
        <p>Ask a platform administrator to send you a password reset link. They create it in the console under <b>Accounts</b>. The link works once, for 24 hours.</p>
        <Button type="button" onClick={() => switchTo("signin")}>Back to sign in</Button>
      </Card>
    );
  }

  if (mode === "register") {
    return (
      <Card title="Create an account" onSubmit={register}>
        <p>A platform administrator approves new accounts before they can be used.</p>
        <Field label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} />
        <Field label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} error={errors.username}
          hint="3–40 letters, numbers, dots, dashes or underscores." />
        <Field label="Email (optional)" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.email} />
        <Field label="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} hint="At least 10 characters." />
        <Field label="Confirm password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={errors.confirm} />
        {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
        <Button type="submit" disabled={busy}>{busy ? "Please wait…" : "Request account"}</Button>
        <button type="button" className="av-link" onClick={() => switchTo("signin")}>I already have an account</button>
      </Card>
    );
  }

  return (
    <Card title="Sign in" onSubmit={signIn}>
      <Field label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} error={errors.username} />
      <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} />
      {error ? <div className="av-banner bad" role="alert">{error}</div> : null}
      <Button type="submit" disabled={busy}>{busy ? "Please wait…" : "Continue"}</Button>
      <div className="cx-signin-links">
        <button type="button" className="av-link" onClick={() => switchTo("forgot")}>Forgot your password?</button>
        <button type="button" className="av-link" onClick={() => switchTo("register")}>Create an account</button>
      </div>
    </Card>
  );
}

/** /reset?token=…: a one-time link from a platform administrator to choose a new password. */
export function ResetPassword() {
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const [who, setWho] = useState<{ username: string; name: string } | null>(null);
  const [invalid, setInvalid] = useState<string>();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) { setInvalid("This link is incomplete. Open the whole link you were sent."); return; }
    api<{ username: string; name: string }>("GET", `/admin/auth/reset/${encodeURIComponent(token)}`).then(setWho).catch((e) => setInvalid((e as Error).message));
  }, [token]);

  async function save(e: FormEvent) {
    e.preventDefault();
    const missing: FieldErrors = {};
    if (password.length < 10) missing.password = "Use at least 10 characters.";
    if (confirm !== password) missing.confirm = "The two passwords don't match.";
    setErrors(missing);
    if (Object.keys(missing).length) return;
    setBusy(true);
    try {
      await api("POST", "/admin/auth/reset", { token, password });
      history.replaceState(null, "", "/");
      setDone(true);
    } catch (err) {
      const f = fieldErrors(err);
      if (Object.keys(f).length) setErrors(f); else setInvalid((err as Error).message);
    } finally { setBusy(false); }
  }

  const toSignIn = () => { history.replaceState(null, "", "/"); location.reload(); };
  if (done) return <Card title="Password changed"><p>Sign in with <b>{who?.username}</b> and your new password.</p><Button type="button" onClick={toSignIn}>Sign in</Button></Card>;
  if (invalid) return <Card title="This link doesn't work"><div className="av-banner bad" role="alert">{invalid}</div><Button type="button" onClick={toSignIn}>Go to sign in</Button></Card>;
  if (!who) return null;
  return (
    <Card title="Choose a new password" onSubmit={save}>
      <p>For <b>{who.name}</b> ({who.username}).</p>
      <Field label="New password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} hint="At least 10 characters." />
      <Field label="Confirm new password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={errors.confirm} />
      <Button type="submit" disabled={busy}>{busy ? "Please wait…" : "Save new password"}</Button>
    </Card>
  );
}
