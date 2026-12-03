#!/usr/bin/env bash
# Runs a one-off command in the Availo API image, inside the AWS network next to the database,
# and prints its output. Run it in AWS CloudShell (us-east-1) after the first deploy.
#
#   bash infra/aws/run-once.sh seed-production 0803xxxxxxx "Your Name"
#   bash infra/aws/run-once.sh mfa-reset 0803xxxxxxx "lost phone"
set -euo pipefail
REGION="${AWS_REGION:-us-east-1}"
CLUSTER=availo
SERVICE=availo-api

case "${1:-}" in
  seed-production)
    [[ $# -eq 3 ]] || { echo 'Usage: run-once.sh seed-production <mobile> "<name>"' >&2; exit 2; }
    CMD='["sh","apps/api/docker-entrypoint.sh","node_modules/.bin/tsx","packages/db/src/seed-production.ts"]'
    ENV=$(jq -nc --arg m "$2" --arg n "$3" '[{name:"ADMIN_MOBILE",value:$m},{name:"ADMIN_NAME",value:$n}]') ;;
  mfa-reset)
    [[ $# -eq 3 ]] || { echo 'Usage: run-once.sh mfa-reset <mobile> "<reason>"' >&2; exit 2; }
    CMD=$(jq -nc --arg m "$2" --arg r "$3" '["sh","apps/api/docker-entrypoint.sh","node_modules/.bin/tsx","apps/api/src/cli/gate-admin.ts","admin","mfa-reset",$m,$r]')
    ENV='[]' ;;
  *) echo "Usage: run-once.sh seed-production|mfa-reset …" >&2; exit 2 ;;
esac

svc=$(aws ecs describe-services --region "$REGION" --cluster "$CLUSTER" --services "$SERVICE" --query 'services[0]')
TASKDEF=$(jq -r .taskDefinition <<<"$svc")
NET=$(jq -c '.networkConfiguration' <<<"$svc")
OVERRIDES=$(jq -nc --argjson cmd "$CMD" --argjson env "$ENV" '{containerOverrides:[{name:"api",command:$cmd,environment:$env}]}')

TASK=$(aws ecs run-task --region "$REGION" --cluster "$CLUSTER" --launch-type FARGATE \
  --task-definition "$TASKDEF" --network-configuration "$NET" --overrides "$OVERRIDES" \
  --started-by "run-once:$1" --query 'tasks[0].taskArn' --output text)
echo "Started $TASK; waiting for it to finish…"
aws ecs wait tasks-stopped --region "$REGION" --cluster "$CLUSTER" --tasks "$TASK"
CODE=$(aws ecs describe-tasks --region "$REGION" --cluster "$CLUSTER" --tasks "$TASK" --query 'tasks[0].containers[0].exitCode' --output text)
aws logs tail /availo/api --region "$REGION" --log-stream-name-prefix "api/api/${TASK##*/}" --since 1h --format short || true
echo "Exit code: $CODE"
[[ "$CODE" == "0" ]]
