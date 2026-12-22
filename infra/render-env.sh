#!/usr/bin/env bash
# Render /opt/krikbuzz/app.env from SSM Parameter Store (/krikbuzz/*).
# Secrets never live in the repo; only this instance (via its IAM role) can read them.
set -euo pipefail
REGION="${AWS_REGION:-ap-south-1}"
OUT=/opt/krikbuzz/app.env
TMP="$(mktemp)"
umask 077

aws ssm get-parameters-by-path --region "$REGION" --path /krikbuzz/ --with-decryption \
  --query 'Parameters[].[Name,Value]' --output text |
  while IFS=$'\t' read -r name value; do
    printf '%s=%s\n' "${name##*/}" "$value"
  done >"$TMP"

{
  echo "NODE_ENV=production"
  echo "PORT=8080"
  echo "AWS_REGION=$REGION"
} >>"$TMP"

install -m 600 "$TMP" "$OUT"
rm -f "$TMP"
echo "rendered $(wc -l <"$OUT") settings into $OUT"
