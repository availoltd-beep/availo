import { DemoServer, freshDb, type Db } from "@availo/demo";

/** The demo page: hosts the stand-in server that both phones talk to. */
const KEY = "av.demo.db";

function load(): Db {
  try {
    const raw = localStorage.getItem(KEY);
    const db = raw ? (JSON.parse(raw) as Db) : null;
    if (db && db.v === 3) return db;
  } catch { /* storage unavailable: start fresh */ }
  return freshDb();
}

const listeners = new Set<() => void>();
const gateOffline = { value: false };

const server = new DemoServer(load(), {
  base: new URL(".", location.href).href,
  changed(db) {
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* keep going in memory */ }
    renderSms(db);
  },
});

// What the apps inside the page reach through window.parent.
(window as unknown as { __availoDemo: unknown }).__availoDemo = {
  handle: (req: Parameters<DemoServer["handle"]>[0]) => server.handle(req),
  offline: (app: "driver" | "gate" | "console") => app === "gate" && gateOffline.value,
  subscribe: (fn: () => void) => { listeners.add(fn); },
  currentQr: () => server.currentQr(),
  providerPage: (ref: string) => server.providerPage(ref),
  providerOutcome: (ref: string, outcome: "success" | "failed", channel: string) => server.providerOutcome(ref, outcome, channel),
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function renderSms(db: Db) {
  const list = $<HTMLUListElement>("sms");
  const items = [...db.sms].reverse().slice(0, 30);
  $("smsEmpty").hidden = items.length > 0;
  list.replaceChildren(...items.map((m) => {
    const li = document.createElement("li");
    const to = document.createElement("div");
    to.className = "to";
    to.textContent = `To ${m.to.replace(/^\+234(\d{3})(\d{3})(\d{4})$/, "0$1 $2 $3")} · ${new Date(m.at).toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" })} WAT`;
    li.append(to);
    const code = /code is (\d{6})/.exec(m.body)?.[1];
    if (code) {
      const c = document.createElement("div");
      c.className = "code";
      c.textContent = code;
      li.append(c);
    }
    const body = document.createElement("div");
    body.textContent = m.body;
    li.append(body);
    return li;
  }));
}

function setSignal(off: boolean) {
  gateOffline.value = off;
  const b = $<HTMLButtonElement>("signal");
  b.textContent = off ? "Gate signal: off" : "Gate signal: on";
  b.classList.toggle("on", !off);
  b.setAttribute("aria-pressed", String(!off));
  const tag = $("signalTag");
  tag.textContent = off ? "No signal" : "Online";
  tag.classList.toggle("off", off);
  for (const fn of listeners) fn();
}

async function reset() {
  if (!window.confirmReset) {
    window.confirmReset = true;
    $("reset").textContent = "Reset? Tap again";
    setTimeout(() => { window.confirmReset = false; $("reset").textContent = "Reset demo"; }, 4000);
    return;
  }
  for (const id of ["driver", "gate", "console"]) $<HTMLIFrameElement>(id).src = "about:blank";
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith("av.")) localStorage.removeItem(k);
    sessionStorage.clear();
  } catch { /* ignore */ }
  await new Promise<void>((done) => {
    try {
      const r = indexedDB.deleteDatabase("availo-gate");
      r.onsuccess = r.onerror = r.onblocked = () => done();
    } catch { done(); }
  });
  location.reload();
}
declare global { interface Window { confirmReset?: boolean } }

// Phones scale to fit the window's height on a desk; full size where there is room.
function fit() {
  const free = window.innerHeight - (document.querySelector("header")!.getBoundingClientRect().height + 110);
  const narrow = window.innerWidth <= 1000;
  const byWidth = narrow ? (window.innerWidth - 40) / 410 : 1;
  const s = Math.max(0.55, Math.min(1, free / 864, byWidth));
  document.documentElement.style.setProperty("--s", s.toFixed(3));
}

function tabs() {
  for (const t of document.querySelectorAll<HTMLButtonElement>(".tab")) {
    t.addEventListener("click", () => {
      for (const o of document.querySelectorAll<HTMLButtonElement>(".tab")) o.setAttribute("aria-selected", String(o === t));
      for (const p of document.querySelectorAll<HTMLElement>("[data-panel]")) p.classList.toggle("shown", p.dataset.panel === t.dataset.show);
    });
  }
}

$("signal").addEventListener("click", () => setSignal(!gateOffline.value));
$("reset").addEventListener("click", () => void reset());
window.addEventListener("resize", fit);
fit();
tabs();
renderSms(server.data);
// Only now, with the stand-in server in place, do the phones start.
for (const f of document.querySelectorAll<HTMLIFrameElement>("iframe[data-src]")) f.src = f.dataset.src!;
