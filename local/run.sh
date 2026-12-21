#!/usr/bin/env bash
# Starts the full local UAT stack: DynamoDB Local + MinIO containers,
# bootstraps the table/bucket, then runs the real backend handler code
# behind a plain HTTP shim on :4000.
set -euo pipefail
cd "$(dirname "$0")"

echo "[run] starting DynamoDB Local + MinIO containers..."
docker compose up -d

echo "[run] waiting for DynamoDB Local..."
until curl -s http://localhost:8000 >/dev/null; do sleep 0.5; done
echo "[run] waiting for MinIO..."
until curl -s http://localhost:9000/minio/health/live >/dev/null; do sleep 0.5; done

export AWS_ENDPOINT_URL_DYNAMODB=http://localhost:8000
export AWS_ENDPOINT_URL_S3=http://localhost:9000
export AWS_S3_FORCE_PATH_STYLE=true
export AWS_ACCESS_KEY_ID=localdev
export AWS_SECRET_ACCESS_KEY=localdev123
export AWS_REGION=eu-west-2
export TABLE_NAME=housingledger
export UPLOAD_BUCKET=housingledger-uploads-local
export SES_FROM_ADDRESS=no-reply@local.test

echo "[run] bootstrapping table + bucket..."
npx tsx bootstrap.ts

echo "[run] starting local API server on :4000..."
npx tsx server.ts
