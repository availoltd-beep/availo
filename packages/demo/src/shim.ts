/**
 * Loaded first inside the driver and gate apps when they are built for the demo
 * (vite --mode demo). It connects the app to the stand-in server on the demo
 * page around it, in place of the network. Nothing here is in a production build.
 */
interface Host {
  handle(req: { method: string; path: string; headers: Record<string, string>; body?: unknown }): Promise<{ status: number; body?: unknown }>;
  offline(app: "driver" | "gate" | "console"): boolean;
  subscribe(fn: () => void): void;
  currentQr(): string | null;
}

export function installDemo(app: "driver" | "gate" | "console", apiBase: string): boolean {
  let host: Host | undefined;
  try { host = (window.parent as unknown as { __availoDemo?: Host }).__availoDemo; } catch { host = undefined; }
  if (!host || window.parent === window) {
    document.body.innerHTML = '<p style="font:16px system-ui;padding:24px">This app runs inside the Availo demo page. Open the demo page instead.</p>';
    return false;
  }
  const h = host;

  // The apps route on the path. Start at "/", or at the route a return link carries (payment page → app).
  const u = new URL(location.href);
  const route = u.searchParams.get("route");
  if (route && route.startsWith("/")) {
    u.searchParams.delete("route");
    history.replaceState(null, "", route + (u.searchParams.size ? `?${u.searchParams}` : ""));
  } else {
    history.replaceState(null, "", "/");
  }

  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(apiBase)) return real(input, init);
    if (h.offline(app)) throw new TypeError("Failed to fetch"); // what a phone with no signal sees
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => { headers[k] = v; });
    const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as unknown) : undefined;
    const r = await h.handle({ method: init?.method ?? "GET", path: url.slice(apiBase.length) || "/", headers, ...(body !== undefined ? { body } : {}) });
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
  };

  // Signal: the page's switch decides what navigator.onLine says, and the app hears the change.
  let online = !h.offline(app);
  try { Object.defineProperty(navigator, "onLine", { configurable: true, get: () => !h.offline(app) }); } catch { /* read-only here */ }
  h.subscribe(() => {
    const now = !h.offline(app);
    if (now !== online) { online = now; window.dispatchEvent(new Event(now ? "online" : "offline")); }
  });

  // The gate's stand-in for its camera: the exact code the driver's phone is showing.
  (window as unknown as { __availoDemoScan?: () => string | null }).__availoDemoScan = () => h.currentQr();
  return true;
}
