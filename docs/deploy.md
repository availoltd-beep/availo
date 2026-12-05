# Deploying Availo

Production runs in two places:

- **Cloudflare Pages** serves the driver, gate and console apps from Cloudflare's edge, including Lagos.
- **Railway, US East (Virginia)** runs the API and PostgreSQL 16, on the Pro plan, which has backups and point-in-time recovery.

The domain is `availosolutions.com`, with DNS on Cloudflare. The API is a Docker container, so moving it to AWS later is a database copy and a change of settings: the AWS stack is ready in `infra/aws` (see the end of this file).

| Host | Serves |
|---|---|
| `app.availosolutions.com` | Driver app (`apps/web`) |
| `gate.availosolutions.com` | Gate app (`apps/gate`), a separate origin from the driver app |
| `console.availosolutions.com` | Console (`apps/console`) |
| `api.availosolutions.com` | API, through Cloudflare's proxy to Railway |

## What is in the repository

| File | Does |
|---|---|
| `Dockerfile`, `apps/api/docker-entrypoint.sh` | The API image; migrates under an advisory lock, then starts. Given a command, runs that instead (seed, MFA reset) |
| `railway.json` | Railway build and deploy: Dockerfile, `/health` check, one replica, US East |
| `.github/workflows/deploy.yml` | After CI passes on `main`: publishes the three apps to Cloudflare Pages |
| `.github/workflows/cloudflare-setup.yml` | Pages projects, subdomains and the zone's SSL mode; safe to run again |
| `packages/db/src/seed-production.ts` | SCIAN as a draft and the first administrator; nothing else |
| `infra/aws/` | The AWS version, for later: CloudFormation stack, secrets script, one-off task runner, and `deploy-aws.yml` |

## First-time set-up on Railway

1. **Plan.** Railway → upgrade the workspace to **Pro** (backups and point-in-time recovery need it).
2. **Project.** New project → **Deploy from GitHub repo** → `availoltd-beep/availo`. Railway finds `railway.json` and builds the Dockerfile. In the service's Settings: name it `api`, region **US East (Virginia)**, branch **main**, and turn on **Wait for CI** so a deploy only follows a green CI run.
3. **Database.** In the same project: **+ New → Database → PostgreSQL**, region **US East**. In its **Backups** tab: enable **point-in-time recovery**, and add a daily backup schedule.
4. **Variables.** On the `api` service → Variables, add:

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (Railway's private network) |
   | `NODE_ENV` | `production` |
   | `APP_BASE_URL` | `https://app.availosolutions.com` |
   | `CORS_ORIGINS` | `https://availosolutions.com,https://www.availosolutions.com,https://app.availosolutions.com,https://gate.availosolutions.com,https://console.availosolutions.com` |
   | `PAYMENT_FALLBACK_EMAIL_DOMAIN` | `availosolutions.com` |
   | `PAYMENT_JOBS` | `on` |
   | `PASS_KEY_ID` | `1` |
   | `JWT_SECRET`, `OTP_PEPPER`, `PASS_SIGNING_KEY`, `PASS_MASTER_KEY` | each a fresh 64-character hex value (`openssl rand -hex 32`). **Keep `PASS_SIGNING_KEY` and `PASS_MASTER_KEY` in a password manager; never change them** |
   | `PAYSTACK_SECRET_KEY` | `sk_test_…` |
   | `SMS_PROVIDER` | `termii` |
   | `TERMII_API_KEY` | from the Termii dashboard |
   | `TERMII_SECRET_KEY` | optional: signs delivery reports. Without it messages still send, but delivery reports are refused and every message stays "sent" |
   | `TERMII_SENDER_ID` | `Availo` (once approved) |
   | `TERMII_BASE_URL` | the base URL on the Termii dashboard |
   | `SENTRY_DSN` | optional |

5. **Domain.** `api` service → Settings → Networking → **Custom domain** `api.availosolutions.com`. Railway shows a **CNAME** and a **TXT** record: add both in Cloudflare exactly as shown, with the CNAME **proxied** (orange cloud). Both are required.
6. **Cloudflare.** Create the GitHub `production` environment (variable `CLOUDFLARE_ACCOUNT_ID`, secret `CLOUDFLARE_API_TOKEN` with Account › Cloudflare Pages › Edit, Zone › DNS › Edit, Zone › Zone Settings › Edit). Run the `cloudflare-setup` workflow with **ssl_mode = full** (Railway requires Full, not Full (strict)) and `api_target` empty.
7. **Deploy.** Merge to `main` (or run `deploy` for the apps). Check `https://api.availosolutions.com/health`.
8. **First administrator and SCIAN.** With the Railway CLI, in your clone: `railway link`, then
   `railway ssh --service "@availo/api" -- sh -c 'ADMIN_USERNAME=<username> ADMIN_NAME="<your name>" node_modules/.bin/tsx packages/db/src/seed-production.ts'`,
   then `railway ssh --service "@availo/api" -- node_modules/.bin/tsx apps/api/src/cli/gate-admin.ts admin login-link <username>` and open the link it prints to choose your password (one use, 24 hours).
   Sign in at `console.availosolutions.com` with username and password; the first sign-in sets up your authenticator app. Then set SCIAN's hours, bays, zones and rate, and add the gate phone and attendants (each attendant gets a username and password you set on the location's Gate tab).
9. **Providers.** Paystack webhook `https://api.availosolutions.com/webhooks/paystack`. Termii delivery-report webhook `https://api.availosolutions.com/webhooks/termii`.

## Afterwards

- Every merge to `main` that passes CI deploys the API (Railway) and the apps (Cloudflare).
- Changing a secret: edit the variable in Railway; it redeploys.
- Logs: the `api` service's Deployments → Logs. Railway's health check runs at deploy only, so add an uptime monitor on `https://api.availosolutions.com/health`.
- Staff sign-in: console and gate use username and password; only the driver app uses SMS codes. New console accounts ask for access on the sign-in page and wait for a platform admin to approve them under **Accounts**.
- Forgotten console password: a platform admin opens **Accounts → Reset password** and sends the one-time link (24 hours). If no platform admin can sign in: `railway ssh --service "@availo/api" -- node_modules/.bin/tsx apps/api/src/cli/gate-admin.ts admin login-link <username or mobile> [new-username]`.
- Forgotten attendant password: change it on the location's Gate tab.
- Lost authenticator: **Accounts → Reset authenticator**, or `railway ssh --service "@availo/api" -- node_modules/.bin/tsx apps/api/src/cli/gate-admin.ts admin mfa-reset <username or mobile> "<reason>"` (audited).
- Database restore: Postgres service → Backups → restore a snapshot, or **restore to a point in time** (creates a new database service alongside the old one).

## Moving to AWS later

1. Create the stack from `infra/aws/availo.yaml` (us-east-1) and fill its secrets with `infra/aws/put-app-secrets.sh`, with `PASS_SIGNING_KEY` and `PASS_MASTER_KEY` set in the environment to the **same** values as Railway, or every issued pass stops working.
2. Put the app in maintenance, `pg_dump` the Railway database and `pg_restore` it into RDS.
3. Run `deploy-aws`, point `api.availosolutions.com` at the load balancer (`cloudflare-setup` with `api_target` and **ssl_mode = strict**), remove the Railway records, and stop the Railway service.
