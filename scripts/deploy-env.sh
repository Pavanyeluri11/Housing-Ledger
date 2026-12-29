# Source this (with bash, not zsh) before running cdk diff / cdk deploy for the
# live dev stack. It reads everything from AWS at run time, so it holds no
# account IDs, emails or URLs.
#
#   bash -c 'source scripts/deploy-env.sh && npm run build --workspace frontend && cd infra && npx cdk diff --strict "${CTX[@]}"'
#   bash -c 'source scripts/deploy-env.sh && cd infra && npx cdk deploy "${CTX[@]}" --require-approval never --outputs-file cdk-outputs.json'
#
# Needs: `aws login --profile housingledger` done, and AWS_ACCOUNT_ID set or
# discoverable from the profile. See AGENTS.md section 5.

# Must run under bash: zsh joins ${X:+-c "..."} into one word, and CDK then
# silently gets no org list. Refuse rather than deploy a broken context.
[ -n "$BASH_VERSION" ] || { echo "deploy-env.sh: run with bash, not zsh"; return 1 2>/dev/null || exit 1; }

export AWS_PROFILE=${AWS_PROFILE:-housingledger} AWS_REGION=ap-southeast-2 CDK_DEFAULT_REGION=ap-southeast-2
export CDK_DEFAULT_ACCOUNT=$(aws sts get-caller-identity --query Account --output text) || { echo "AWS sign-in expired: run aws login --profile $AWS_PROFILE"; return 1; }

# The budget alert email must come from the live stack. A different value deletes the live subscription.
EMAIL=$(aws sns list-subscriptions --query "Subscriptions[?contains(TopicArn,'housingledger-budget-alerts')].Endpoint|[0]" --output json | python3 -I -c "import json,sys;print(json.load(sys.stdin) or '')")
case "$EMAIL" in *[[:space:]]*|None*|"") echo "email lookup failed: stop"; return 1;; *@*) echo "email ok";; esac

# Frontend settings come from the live stack's outputs (Vite prefers these over frontend/.env).
O=$(aws cloudformation describe-stacks --stack-name HousingLedger-dev --query 'Stacks[0].Outputs' --output json)
get(){ python3 -I -c "import json,sys;print(next(o['OutputValue'] for o in json.loads(sys.argv[1]) if o['OutputKey'].startswith(sys.argv[2])))" "$O" "$1"; }
export VITE_API_BASE_URL=$(get ApiApiUrl) VITE_TENANT_USER_POOL_ID=$(get TenantUserPoolId) VITE_TENANT_USER_POOL_CLIENT_ID=$(get TenantUserPoolClientId) VITE_LANDLORD_USER_POOL_ID=$(get LandlordUserPoolId) VITE_LANDLORD_USER_POOL_CLIENT_ID=$(get LandlordUserPoolClientId) VITE_LOCAL_AUTH=false
# D22: Google sign-in. These outputs only exist after the first deploy that adds them, so default to "off".
getopt(){ python3 -I -c "import json,sys;print(next((o['OutputValue'] for o in json.loads(sys.argv[1]) if o['OutputKey'].startswith(sys.argv[2])),''))" "$O" "$1"; }
export VITE_TENANT_OAUTH_DOMAIN=$(getopt TenantOAuthDomain) VITE_LANDLORD_OAUTH_DOMAIN=$(getopt LandlordOAuthDomain) VITE_GOOGLE_SIGNIN=$(getopt GoogleSignIn)

# Optional extra org ids for the daily jobs. The jobs now find every org
# themselves (D20), so this is only a backup. Read from the live schedule so a
# deploy never changes it; set PILOT_ORG_IDS to override.
RULE=$(aws events list-rules --query "Rules[?contains(Name,'AutoCloseSweep')].Name|[0]" --output text)
PILOT=${PILOT_ORG_IDS:-$(aws events list-targets-by-rule --rule "$RULE" --query 'Targets[0].Input' --output text | python3 -I -c "import json,sys;print(','.join(json.load(sys.stdin).get('orgIds',[])))")}

CTX=(-c "budgetAlertEmail=$EMAIL" -c "region=$CDK_DEFAULT_REGION" -c allowNonUkRegion=true)
# D22: Google sign-in, using the Secrets Manager secret NAME (never its values). Set GOOGLE_OAUTH_SECRET= (empty) to turn it off.
GOOGLE_OAUTH_SECRET=${GOOGLE_OAUTH_SECRET-housingledger/dev/google-oauth}
[ -n "$GOOGLE_OAUTH_SECRET" ] && CTX+=(-c "googleOAuthSecret=$GOOGLE_OAUTH_SECRET")
[ -n "$PILOT" ] && CTX+=(-c "pilotOrgIds=$PILOT")
