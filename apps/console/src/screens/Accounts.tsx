import { useEffect, useState } from "react";
import { api } from "../api.js";
import { useToast } from "../App.js";

type Role = "ops_admin" | "platform_admin";
interface Account {
  id: string; username: string | null; name: string; email: string | null; role: Role; status: "pending" | "active" | "off";
  createdAt: string; lastLoginAt: string | null; authenticator: boolean; hasPassword: boolean;
}
const ROLE_LABEL: Record<Role, string> = { ops_admin: "Operations admin", platform_admin: "Platform admin" };
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "Never");

/** Console accounts, for platform administrators: approve requests, set roles, reset passwords. */
export function Accounts({ me }: { me: { id: string } }) {
  const [rows, setRows] = useState<Account[] | null>(null);
  const [error, setError] = useState<string>();
  const [link, setLink] = useState<{ username: string; link: string; expiresAt: string } | null>(null);
  const [toast, say] = useToast();
  useEffect(() => { api<Account[]>("GET", "/admin/accounts").then(setRows).catch((e) => setError((e as Error).message)); }, []);

  async function act(id: string, action: string, body: object = {}, done?: string) {
    setError(undefined);
    try { setRows(await api<Account[]>("POST", `/admin/accounts/${id}/${action}`, body)); if (done) say(done); }
    catch (e) { setError((e as Error).message); }
  }
  async function resetLink(a: Account) {
    setError(undefined);
    try { setLink(await api<{ username: string; link: string; expiresAt: string }>("POST", `/admin/accounts/${a.id}/reset-link`, {})); }
    catch (e) { setError((e as Error).message); }
  }

  const pending = rows?.filter((r) => r.status === "pending") ?? [];
  const others = rows?.filter((r) => r.status !== "pending") ?? [];
  return (
    <>
      <div className="cx-head"><div><h1>Accounts</h1><p>People who use this console. New accounts wait here until you approve them.</p></div></div>
      {error ? <div className="av-banner bad" role="alert">{error}</div> : null}

      {link ? (
        <div className="cx-card cx-link-card" role="status">
          <h2>Reset link for {link.username}</h2>
          <p>Send this to them yourself (by a channel you trust). It works once, until {when(link.expiresAt)}, and replaces any earlier link.</p>
          <div className="cx-copy"><input readOnly value={link.link} aria-label="Reset link" onFocus={(e) => e.target.select()} />
            <button type="button" className="av-btn" onClick={() => navigator.clipboard.writeText(link.link).then(() => say("Link copied"), () => undefined)}>Copy</button></div>
          <button type="button" className="av-link" onClick={() => setLink(null)}>Done</button>
        </div>
      ) : null}

      {pending.length ? (
        <div className="cx-card">
          <h2>Waiting for approval<small>{pending.length}</small></h2>
          <ul className="cx-accounts">
            {pending.map((a) => (
              <li key={a.id}>
                <div><b>{a.name}</b><span className="muted">{a.username}{a.email ? ` · ${a.email}` : ""} · asked {when(a.createdAt)}</span></div>
                <div className="cx-actions">
                  <button type="button" className="av-btn" onClick={() => act(a.id, "approve", { role: "ops_admin" }, `${a.name} approved`)}>Approve as operations admin</button>
                  <button type="button" className="av-btn outline" onClick={() => act(a.id, "approve", { role: "platform_admin" }, `${a.name} approved`)}>Approve as platform admin</button>
                  <button type="button" className="av-btn outline" onClick={() => act(a.id, "reject", {}, "Request declined")}>Decline</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="cx-card">
        <h2>Console accounts</h2>
        <p className="av-hint">Operations admins run locations, gate phones and attendants. Platform admins can also manage these accounts.</p>
        <ul className="cx-accounts">
          {others.map((a) => (
            <li key={a.id} className={a.status === "off" ? "off" : undefined}>
              <div>
                <b>{a.name}{a.id === me.id ? " (you)" : ""}</b>
                <span className="muted">{a.username ?? "No username yet"} · {ROLE_LABEL[a.role]}{a.status === "off" ? " · switched off" : ""}</span>
                <span className="muted">{a.lastLoginAt ? `Last signed in ${when(a.lastLoginAt)}` : "Never signed in"} · {a.authenticator ? "authenticator set up" : "no authenticator yet"}</span>
              </div>
              <div className="cx-actions">
                {a.status === "active" ? (
                  <>
                    <button type="button" className="av-btn outline" onClick={() => resetLink(a)}>Reset password</button>
                    {a.authenticator ? <button type="button" className="av-btn outline" onClick={() => act(a.id, "reset-authenticator", {}, "They'll set up a new authenticator at their next sign-in")}>Reset authenticator</button> : null}
                    {a.id !== me.id ? (
                      <>
                        <button type="button" className="av-btn outline" onClick={() => act(a.id, "role", { role: a.role === "ops_admin" ? "platform_admin" : "ops_admin" }, "Role changed")}>
                          Make {a.role === "ops_admin" ? "platform admin" : "operations admin"}
                        </button>
                        <button type="button" className="av-btn outline" onClick={() => act(a.id, "deactivate", {}, `${a.name} switched off`)}>Switch off</button>
                      </>
                    ) : null}
                  </>
                ) : <button type="button" className="av-btn outline" onClick={() => act(a.id, "reactivate", {}, `${a.name} switched back on`)}>Switch back on</button>}
              </div>
            </li>
          ))}
        </ul>
      </div>
      {toast}
    </>
  );
}
