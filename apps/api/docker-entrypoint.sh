#!/bin/sh
# Starts the Availo API in its container.
# On AWS the database password arrives as its own secret, so the connection string is
# built here, with TLS verified against the RDS certificate authorities (NFR-SEC-03).
set -eu
if [ -z "${DATABASE_URL:-}" ]; then
  : "${DB_HOST:?DB_HOST or DATABASE_URL must be set}" "${DB_USER:?}" "${DB_PASSWORD:?}"
  DATABASE_URL="postgres://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT:-5432}/${DB_NAME:-availo}?sslmode=verify-full&sslrootcert=/usr/local/share/availo/rds-global-bundle.pem"
  export DATABASE_URL
fi
# Migrations run under an advisory lock, so instances starting together take turns.
node_modules/.bin/tsx packages/db/src/migrate.ts
# With arguments, run that one-off command (infra/aws/run-once.sh) instead of the API.
if [ "$#" -gt 0 ]; then exec "$@"; fi
exec node_modules/.bin/tsx apps/api/src/main.ts
