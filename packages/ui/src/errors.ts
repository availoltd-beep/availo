/**
 * Error reporting for the driver, gate and console apps (NFR-SEC-12). Loaded only when the
 * build has VITE_SENTRY_DSN. Nothing a driver or attendant typed is sent: no breadcrumbs of
 * inputs, no request bodies, no query strings (codes, PINs and passes travel in them), no user.
 */
export async function initErrorReporting(app: "driver" | "gate" | "console", dsn: string | undefined): Promise<void> {
  if (!dsn) return;
  const Sentry = await import("@sentry/browser");
  Sentry.init({
    dsn,
    environment: app,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    integrations: (defaults) => defaults.filter((i) => i.name !== "Breadcrumbs"),
    beforeSend(event) {
      if (event.request) {
        delete event.request.data;
        delete event.request.query_string;
        delete event.request.cookies;
        delete event.request.headers;
        if (event.request.url) event.request.url = event.request.url.split(/[?#]/)[0] ?? "";
      }
      delete event.user;
      return event;
    },
  });
}
