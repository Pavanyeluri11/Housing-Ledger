#!/usr/bin/env bash
# Starts the frontend dev server pointed at the local UAT backend
# (local/run.sh must already be running). Exports local-only env vars
# directly rather than writing a .env.local file.
set -euo pipefail
cd "$(dirname "$0")/../frontend"

export VITE_API_BASE_URL=http://localhost:4000
export VITE_LOCAL_AUTH=true
export VITE_TENANT_USER_POOL_ID=local
export VITE_TENANT_USER_POOL_CLIENT_ID=local
export VITE_LANDLORD_USER_POOL_ID=local
export VITE_LANDLORD_USER_POOL_CLIENT_ID=local

npx vite --port 5173
