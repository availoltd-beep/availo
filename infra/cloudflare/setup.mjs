// One-time (and safe to repeat) Cloudflare set-up for Availo, run by the
// "cloudflare-setup" GitHub workflow or by hand with Node 22:
//
//   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… DOMAIN=availasolutions.com \
//   API_TARGET=<load balancer DNS name> node infra/cloudflare/setup.mjs
//
// ACM_VALIDATION_NAME / ACM_VALIDATION_VALUE (optional) add the AWS certificate's
// validation record, unproxied, while the AWS stack waits for it.
//
// It creates the three Pages projects, gives each its own subdomain (the gate app must be a
// separate origin from the driver app), points api.<domain> at the AWS load balancer through
// Cloudflare's proxy, and sets SSL to Full (strict) so Cloudflare verifies the AWS certificate.
// Token permissions: Account › Cloudflare Pages › Edit; Zone › DNS › Edit; Zone › Zone Settings › Edit.

const API = "https://api.cloudflare.com/client/v4";
const env = (k, d) => { const v = process.env[k] ?? d; if (!v) throw new Error(`${k} must be set`); return v; };

export const APPS = [
  { project: "availo-driver", sub: "app" },
  { project: "availo-gate", sub: "gate" },
  { project: "availo-console", sub: "console" },
];

export async function setup({ token, accountId, domain, apiTarget, acmValidation = null, fetchFn = fetch, log = console.log }) {
  const cf = async (method, path, body) => {
    const res = await fetchFn(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 404) return null;
    if (!res.ok || json.success === false) {
      throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json.errors ?? json).slice(0, 300)}`);
    }
    return json.result;
  };

  const zones = await cf("GET", `/zones?name=${encodeURIComponent(domain)}`);
  const zone = zones?.[0];
  if (!zone) throw new Error(`Zone ${domain} not found for this token`);

  const upsertCname = async (name, content, proxied = true) => {
    const existing = (await cf("GET", `/zones/${zone.id}/dns_records?type=CNAME&name=${encodeURIComponent(name)}`)) ?? [];
    const record = { type: "CNAME", name, content, proxied, ttl: 1 };
    if (existing[0]) {
      if (existing[0].content === content && existing[0].proxied === proxied) return log(`DNS ${name} already → ${content}`);
      await cf("PUT", `/zones/${zone.id}/dns_records/${existing[0].id}`, record);
      return log(`DNS ${name} updated → ${content}`);
    }
    await cf("POST", `/zones/${zone.id}/dns_records`, record);
    log(`DNS ${name} created → ${content}`);
  };

  for (const { project, sub } of APPS) {
    const host = `${sub}.${domain}`;
    let p = await cf("GET", `/accounts/${accountId}/pages/projects/${project}`);
    if (!p) {
      p = await cf("POST", `/accounts/${accountId}/pages/projects`, { name: project, production_branch: "main" });
      log(`Pages project ${project} created`);
    } else log(`Pages project ${project} exists`);
    const domains = (await cf("GET", `/accounts/${accountId}/pages/projects/${project}/domains`)) ?? [];
    if (!domains.some((d) => d.name === host)) {
      await cf("POST", `/accounts/${accountId}/pages/projects/${project}/domains`, { name: host });
      log(`Custom domain ${host} attached to ${project}`);
    } else log(`Custom domain ${host} already attached`);
    await upsertCname(host, p.subdomain ?? `${project}.pages.dev`);
  }

  // The AWS certificate's validation record must not be proxied, or AWS cannot see it.
  if (acmValidation) await upsertCname(acmValidation.name.replace(/\.$/, ""), acmValidation.value.replace(/\.$/, ""), false);

  if (apiTarget) await upsertCname(`api.${domain}`, apiTarget);
  else log("API_TARGET not given: api record left alone");

  await cf("PATCH", `/zones/${zone.id}/settings/ssl`, { value: "strict" });
  log("SSL mode: Full (strict)");
  await cf("PATCH", `/zones/${zone.id}/settings/always_use_https`, { value: "on" });
  log("Always Use HTTPS: on");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await setup({
    token: env("CLOUDFLARE_API_TOKEN"),
    accountId: env("CLOUDFLARE_ACCOUNT_ID"),
    domain: env("DOMAIN", "availasolutions.com"),
    apiTarget: process.env.API_TARGET || null,
    acmValidation: process.env.ACM_VALIDATION_NAME && process.env.ACM_VALIDATION_VALUE
      ? { name: process.env.ACM_VALIDATION_NAME, value: process.env.ACM_VALIDATION_VALUE } : null,
  });
}
