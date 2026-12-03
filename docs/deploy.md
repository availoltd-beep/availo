# Deploying Availo

Production runs in two places: the driver, gate and console apps on **Cloudflare Pages** (served from Cloudflare's edge, including Lagos), and the API and PostgreSQL 16 on **AWS us-east-1** (ECS Fargate behind an HTTPS load balancer, RDS, Secrets Manager). The domain is `availasolutions.com`, with DNS on Cloudflare.

| Host | Serves |
|---|---|
| `app.availasolutions.com` | Driver app (`apps/web`) |
| `gate.availasolutions.com` | Gate app (`apps/gate`), a separate origin from the driver app |
| `console.availasolutions.com` | Console (`apps/console`) |
| `api.availasolutions.com` | API, through Cloudflare's proxy to the AWS load balancer |

## What is in the repository

| File | Does |
|---|---|
| `infra/aws/availo.yaml` | CloudFormation stack: network, RDS (encrypted, TLS only, 14 days of point-in-time recovery, deletion protection), ECR, ECS cluster and service, load balancer and certificate, secrets, the GitHub deploy role and alarms by email |
| `infra/aws/put-app-secrets.sh` | Fills the app secret; generates the JWT, OTP and pass keys once and never replaces them |
| `infra/cloudflare/setup.mjs` | Pages projects, subdomains, the api record and Full (strict) TLS; safe to run again |
| `Dockerfile`, `apps/api/docker-entrypoint.sh` | The API image; migrates under an advisory lock, then starts |
| `.github/workflows/deploy.yml` | After CI passes on `main`: builds and pushes the API image, rolls the service, checks `/health`, and publishes the three apps |
| `.github/workflows/cloudflare-setup.yml` | Runs the Cloudflare set-up from GitHub |
| `infra/aws/run-once.sh` | Runs the production seed or an MFA reset inside AWS, next to the database |
| `packages/db/src/seed-production.ts` | SCIAN as a draft and the first administrator; nothing else |

## First-time set-up

1. **AWS stack.** In the AWS console, region **N. Virginia (us-east-1)**, open CloudFormation → Create stack → Upload `infra/aws/availo.yaml`, name it `availo`, and give your alert email. Leave `DesiredCount` at 0.
2. **Certificate.** While the stack waits on `ApiCertificate`, open Certificate Manager, copy the CNAME name and value for `api.availasolutions.com`, and run the `cloudflare-setup` workflow with those two inputs (or add the record in Cloudflare as DNS only). The stack then completes.
3. **Secrets.** Open AWS CloudShell in us-east-1, clone the repository, and run `bash infra/aws/put-app-secrets.sh`. Store the two pass keys it prints in a password manager.
4. **GitHub environment `production`.** Variables `AWS_DEPLOY_ROLE_ARN` (stack output) and `CLOUDFLARE_ACCOUNT_ID`; secret `CLOUDFLARE_API_TOKEN` (Account › Cloudflare Pages › Edit; Zone › DNS › Edit; Zone › Zone Settings › Edit).
5. **Cloudflare.** Run the `cloudflare-setup` workflow with `api_target` set to the stack output `LoadBalancerDnsName`.
6. **Deploy.** Run the `deploy` workflow, or merge to `main`.
7. **First administrator and SCIAN.** In CloudShell: `bash infra/aws/run-once.sh seed-production <your mobile> "<your name>"`. This creates SCIAN as a draft and you as the platform administrator. Sign in at `console.availasolutions.com`; the first sign-in sets up your authenticator app. Then set SCIAN's hours, bays, zones and rate, and add the gate phone and attendants.
8. **Providers.** Paystack webhook `https://api.availasolutions.com/webhooks/paystack`. Termii delivery-report webhook `https://api.availasolutions.com/webhooks/termii`.

## Afterwards

- Every merge to `main` that passes CI deploys itself.
- Changing a secret: run `put-app-secrets.sh` again, then the restart command it prints.
- Logs: CloudWatch log group `/availo/api`. Alarms: API server errors, no healthy API task, payment or refund errors, database storage and CPU.
- Lost authenticator: `bash infra/aws/run-once.sh mfa-reset <mobile> "<reason>"` (audited); the administrator sets it up again at the next sign-in.
- Error reporting: the API reads `SENTRY_DSN` from the app secret; the apps read the `SENTRY_DSN_APPS` variable at build time.
- Database restore: RDS → `availo-production` → Restore to point in time (any second in the last 14 days, into a new instance).
