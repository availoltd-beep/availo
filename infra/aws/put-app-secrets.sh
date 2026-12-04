#!/usr/bin/env bash
# Fills the Availo production secret (availo/production/app) in AWS Secrets Manager.
# Run it in AWS CloudShell (us-east-1), which already has the AWS CLI, jq and openssl:
#
#   bash infra/aws/put-app-secrets.sh
#
# - JWT_SECRET, OTP_PEPPER, PASS_SIGNING_KEY and PASS_MASTER_KEY are generated here, once.
#   A key that already has a value is never replaced: a new PASS_SIGNING_KEY or
#   PASS_MASTER_KEY would invalidate every pass already issued.
# - Paystack, Termii and Sentry values are asked for (input hidden). Press Enter to keep
#   the current value.
# - The two pass keys are shown once at the end. Keep them offline (a password manager);
#   losing them invalidates every pass, leaking them lets anyone forge one.
set -euo pipefail
SECRET_ID="${SECRET_ID:-availo/production/app}"
REGION="${AWS_REGION:-us-east-1}"

current=$(aws secretsmanager get-secret-value --region "$REGION" --secret-id "$SECRET_ID" --query SecretString --output text)
get() { jq -r --arg k "$1" '.[$k] // ""' <<<"$current"; }
is_unset() { local v; v=$(get "$1"); [[ -z "$v" || "$v" == "unset" ]]; }

next="$current"
set_key() { next=$(jq --arg k "$1" --arg v "$2" '.[$k] = $v' <<<"$next"); }

generated=()
# Moving from Railway: set PASS_SIGNING_KEY and PASS_MASTER_KEY in the environment to carry
# the existing keys over, or every pass already issued stops working.
for k in JWT_SECRET OTP_PEPPER PASS_SIGNING_KEY PASS_MASTER_KEY; do
  if is_unset "$k"; then
    if [[ -n "${!k:-}" ]]; then set_key "$k" "${!k}"; else set_key "$k" "$(openssl rand -hex 32)"; generated+=("$k"); fi
  fi
done

ask() {
  local key="$1" prompt="$2" pattern="$3" value
  while true; do
    read -r -s -p "$prompt$(is_unset "$key" && echo '' || echo ' [Enter keeps current]'): " value; echo
    if [[ -z "$value" ]]; then
      if is_unset "$key" && [[ "$key" != "SENTRY_DSN" ]]; then echo "  required"; continue; fi
      return
    fi
    if [[ "$value" =~ $pattern ]]; then set_key "$key" "$value"; return; fi
    echo "  that does not look right; try again"
  done
}
ask PAYSTACK_SECRET_KEY "Paystack secret key (sk_test_... for now)" '^sk_(test|live)_[A-Za-z0-9]+$'
ask TERMII_API_KEY "Termii API key" '^[A-Za-z0-9_-]{10,}$'
ask TERMII_SECRET_KEY "Termii secret key (signs delivery reports)" '^[A-Za-z0-9_-]{10,}$'
ask SENTRY_DSN "Sentry DSN for the API (optional)" '^https://.+@.+/[0-9]+$'

if [[ "$next" == "$current" ]]; then echo "Nothing changed."; exit 0; fi
aws secretsmanager put-secret-value --region "$REGION" --secret-id "$SECRET_ID" --secret-string "$next" >/dev/null
echo "Saved $SECRET_ID."
if ((${#generated[@]})); then echo "Generated: ${generated[*]}"; fi
if printf '%s\n' "${generated[@]}" | grep -q '^PASS_'; then
  echo
  echo "Copy these two keys into your password manager now. They are not shown again here."
  echo "PASS_SIGNING_KEY=$(jq -r .PASS_SIGNING_KEY <<<"$next")"
  echo "PASS_MASTER_KEY=$(jq -r .PASS_MASTER_KEY <<<"$next")"
fi
echo "Restart the API to pick up changes: aws ecs update-service --region $REGION --cluster availo --service availo-api --force-new-deployment"
