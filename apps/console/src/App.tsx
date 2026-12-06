import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "@availo/ui";
import { api, session } from "./api.js";
import { go, navigate, usePath } from "./router.js";
import { ResetPassword, SignIn } from "./screens/SignIn.js";
import { Accounts } from "./screens/Accounts.js";
import { Locations } from "./screens/Locations.js";
import { NewLocation } from "./screens/NewLocation.js";
import { LocationScreen } from "./screens/Location.js";
import { Enquiries, EnquiryScreen } from "./screens/Enquiries.js";
import { TrainingRequests, TrainingScreen } from "./screens/Training.js";
import { BpChecks } from "./screens/BpChecks.js";

export interface Admin { id: string; name: string; role: string }

/** US-139: the operations console. Locations is its first module; the rest arrive in sprint 6. */
export function App() {
  const path = usePath();
  const [admin, setAdmin] = useState<Admin | null>(null);
  const [newEnquiries, setNewEnquiries] = useState(0);
  const [newTraining, setNewTraining] = useState(0);
  // The count of unread enquiries beside the menu link, refreshed on every page change.
  useEffect(() => {
    if (!admin) return;
    api<{ newCount: number }>("GET", "/admin/enquiries").then((r) => setNewEnquiries(r.newCount)).catch(() => undefined);
    api<{ newCount: number }>("GET", "/admin/training-enquiries").then((r) => setNewTraining(r.newCount)).catch(() => undefined);
  }, [admin, path]);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const out = () => { setAdmin(null); navigate("/", true); };
    window.addEventListener("avc:signed-out", out);
    return () => window.removeEventListener("avc:signed-out", out);
  }, []);
  useEffect(() => {
    if (!session.token) { setChecked(true); return; }
    api<Admin>("GET", "/admin/me").then(setAdmin).catch(() => session.clear()).finally(() => setChecked(true));
  }, []);

  // A reset link is opened by someone who can't sign in, so it comes before everything else.
  if (path === "/reset") return <ResetPassword />;
  if (!checked) return null;
  if (!admin) return <SignIn onSignedIn={(a) => { setAdmin(a); navigate("/locations", true); }} />;

  const loc = /^\/locations\/([0-9a-f-]{36})$/.exec(path);
  const enq = /^\/enquiries\/([0-9a-f-]{36})$/.exec(path);
  const trn = /^\/training\/([0-9a-f-]{36})$/.exec(path);
  let screen: ReactNode;
  if (loc) screen = <LocationScreen key={loc[1]} id={loc[1]!} />;
  else if (enq) screen = <EnquiryScreen key={enq[1]} id={enq[1]!} />;
  else if (path === "/enquiries") screen = <Enquiries />;
  else if (trn) screen = <TrainingScreen key={trn[1]} id={trn[1]!} />;
  else if (path === "/training") screen = <TrainingRequests />;
  else if (path === "/bp-checks") screen = <BpChecks />;
  else if (path === "/accounts" && admin.role === "platform_admin") screen = <Accounts me={admin} />;
  else if (path === "/locations/new") screen = <NewLocation />;
  else { if (path !== "/locations") queueMicrotask(() => navigate("/locations", true)); screen = <Locations />; }

  return (
    <div className="cx">
      <aside className="cx-side">
        <div className="cx-brand"><div className="av-mark" aria-hidden="true">A</div><div><b>Availo</b><small>Operations console</small></div></div>
        <nav className="cx-nav" aria-label="Console">
          <a href="/locations" onClick={go("/locations")} aria-current={path.startsWith("/locations") ? "page" : undefined}><Icon name="building" size={18} />Locations</a>
          <a href="/enquiries" onClick={go("/enquiries")} aria-current={path.startsWith("/enquiries") ? "page" : undefined}><Icon name="receipt" size={18} />Parking enquiries{newEnquiries ? <span className="badge" aria-label={`${newEnquiries} new`}>{newEnquiries}</span> : null}</a>
          <a href="/training" onClick={go("/training")} aria-current={path.startsWith("/training") ? "page" : undefined}><Icon name="list" size={18} />Training requests{newTraining ? <span className="badge" aria-label={`${newTraining} new`}>{newTraining}</span> : null}</a>
          <a href="/bp-checks" onClick={go("/bp-checks")} aria-current={path === "/bp-checks" ? "page" : undefined}><Icon name="heart" size={18} />BP checks</a>
          {admin.role === "platform_admin" ? <a href="/accounts" onClick={go("/accounts")} aria-current={path === "/accounts" ? "page" : undefined}><Icon name="account" size={18} />Accounts</a> : null}
          <span><Icon name="alert" size={18} />Incidents<em className="later">Sprint 6</em></span>
          <span><Icon name="receipt" size={18} />Reports<em className="later">Sprint 7</em></span>
        </nav>
        <div className="cx-who">
          <span>{admin.name}</span>
          <button type="button" onClick={() => { session.clear(); setAdmin(null); navigate("/", true); }}>Sign out</button>
        </div>
      </aside>
      <main className="cx-main">{screen}</main>
    </div>
  );
}

/** A short confirmation in the corner after a save. */
export function useToast(): [ReactNode, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 2600); return () => clearTimeout(t); }, [msg]);
  return [msg ? <div className="cx-toast" role="status">{msg}</div> : null, setMsg];
}
