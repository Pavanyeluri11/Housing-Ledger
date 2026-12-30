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

# HL-006: the app lives in London (eu-west-2). DEPLOY_REGION=ap-southeast-2 targets the old
# Sydney rehearsal stack (fake data only) until it is removed.
DEPLOY_REGION=${DEPLOY_REGION:-eu-west-2}
export AWS_PROFILE=${AWS_PROFILE:-housingledger} AWS_REGION=$DEPLOY_REGION CDK_DEFAULT_REGION=$DEPLOY_REGION
export CDK_DEFAULT_ACCOUNT=$(aws sts get-caller-identity --query Account --output text) || { echo "AWS sign-in expired: run aws login --profile $AWS_PROFILE"; return 1; }

# The budget alert email must come from the live stack. A different value deletes the live subscription.
subs(){ aws sns list-subscriptions --region "$1" --query "Subscriptions[?contains(TopicArn,'housingledger-budget-alerts')].Endpoint|[0]" --output json | python3 -I -c "import json,sys;print(json.load(sys.stdin) or '')"; }
EMAIL=$(subs "$DEPLOY_REGION")
# First deploy in a new region: no subscription there yet, so take the address from the Sydney stack.
if [ -z "$EMAIL" ] && [ "$DEPLOY_REGION" != ap-southeast-2 ]; then EMAIL=$(subs ap-southeast-2); fi
case "$EMAIL" in *[[:space:]]*|None*|"") echo "email lookup failed: stop"; return 1;; *@*) echo "email ok";; esac

# Frontend settings come from the live stack's outputs (Vite prefers these over frontend/.env).
O=$(aws cloudformation describe-stacks --stack-name HousingLedger-dev --query 'Stacks[0].Outputs' --output json 2>/dev/null || echo '[]')
if [ "$O" = "[]" ]; then echo "note: no HousingLedger-dev stack in $DEPLOY_REGION yet (first deploy): the site is built with placeholder settings; deploy twice"; fi
get(){ python3 -I -c "import json,sys;print(next((o['OutputValue'] for o in json.loads(sys.argv[1]) if o['OutputKey'].startswith(sys.argv[2])),''))" "$O" "$1"; }
export VITE_API_BASE_URL=$(get ApiApiUrl) VITE_TENANT_USER_POOL_ID=$(get TenantUserPoolId) VITE_TENANT_USER_POOL_CLIENT_ID=$(get TenantUserPoolClientId) VITE_LANDLORD_USER_POOL_ID=$(get LandlordUserPoolId) VITE_LANDLORD_USER_POOL_CLIENT_ID=$(get LandlordUserPoolClientId) VITE_LOCAL_AUTH=false
# D22: Google sign-in. These outputs only exist after the first deploy that adds them, so default to "off".
getopt(){ python3 -I -c "import json,sys;print(next((o['OutputValue'] for o in json.loads(sys.argv[1]) if o['OutputKey'].startswith(sys.argv[2])),''))" "$O" "$1"; }
export VITE_TENANT_OAUTH_DOMAIN=$(getopt TenantOAuthDomain) VITE_LANDLORD_OAUTH_DOMAIN=$(getopt LandlordOAuthDomain) VITE_GOOGLE_SIGNIN=$(getopt GoogleSignIn)

# Optional extra org ids for the daily jobs. The jobs now find every org
# themselves (D20), so this is only a backup. Read from the live schedule so a
# deploy never changes it; set PILOT_ORG_IDS to override.
RULE=$(aws events list-rules --query "Rules[?contains(Name,'AutoCloseSweep')].Name|[0]" --output text)
if [ -n "$PILOT_ORG_IDS" ] || [ "$RULE" = None ] || [ -z "$RULE" ]; then PILOT=${PILOT_ORG_IDS:-}
else PILOT=$(aws events list-targets-by-rule --rule "$RULE" --query 'Targets[0].Input' --output text | python3 -I -c "import json,sys;print(','.join(json.load(sys.stdin).get('orgIds',[])))"); fi

CTX=(-c "budgetAlertEmail=$EMAIL" -c "region=$CDK_DEFAULT_REGION")
# Only the old Sydney rehearsal stack needs the non-UK override (fake data only).
if [ "$DEPLOY_REGION" != eu-west-2 ]; then CTX+=(-c allowNonUkRegion=true); fi
# D22: Google sign-in, using the Secrets Manager secret NAME (never its values). Set GOOGLE_OAUTH_SECRET= (empty) to turn it off.
GOOGLE_OAUTH_SECRET=${GOOGLE_OAUTH_SECRET-housingledger/dev/google-oauth}
if [ -n "$GOOGLE_OAUTH_SECRET" ]; then CTX+=(-c "googleOAuthSecret=$GOOGLE_OAUTH_SECRET"); fi
if [ -n "$PILOT" ]; then CTX+=(-c "pilotOrgIds=$PILOT"); fi
