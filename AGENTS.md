# AGENTS.md: working on and deploying HousingLedger

This is for an AI coding agent (or a developer) picking up this repo. It
covers how to change the code safely, check it, and deploy it to AWS, either
the owner's existing account or a new one they ask for.

Read `README.md` for what the product does and `docs/DECISIONS.md` for why
it's built this way. `MVP-plan.md` is the full product spec. This file
covers how to work, and the traps already hit.

---

## 1. Rules that always apply

1. **Ask before deploying, and before anything that costs money or deletes data.** Run `cdk diff`, show the user the summary, then deploy. Never run `cdk destroy` unless asked.
2. **Never commit secrets or machine-specific files.** `.gitignore` already excludes `.env`, `cdk-outputs.json`, `cdk.out/`, `.claude/` and `.mcp.json`. Before every commit, run `git status` and check that none of them appear.
3. **Don't put personal details in the repo**: no AWS account IDs, emails, user pool IDs or API URLs. They belong in command-line context values, `frontend/.env` or `cdk-outputs.json`, all of which are ignored by git.
4. **Real tenant data must never go into a non-UK region.** `infra/bin/app.ts` refuses to deploy outside `eu-west-2` unless you pass `-c allowNonUkRegion=true`, which means *fake data only*. Don't remove that guard.

---

## 2. Repo map

| Path | What's there |
|---|---|
| `backend/src/handlers/` | One Lambda per API route, plus two scheduled jobs |
| `backend/src/ai/` | Bedrock calls (`bedrock.ts`), guardrails, the 3 AI features |
| `backend/src/db/` | DynamoDB single-table access. `keys.ts` is the **only** place keys are built |
| `backend/src/state-machine/` | Allowed case state transitions |
| `backend/src/ledger/` | The hash chain (RFC 8785 + SHA-256). Don't change the hashing; it would break verification of existing records |
| `backend/test/` | Vitest tests. AWS is mocked, so no account is needed |
| `infra/lib/` | CDK constructs. `api-construct.ts` defines routes and IAM |
| `infra/lib/bedrock-model.ts` | Picks the Bedrock model profile from the deploy region |
| `frontend/src/` | React + Vite SPA |
| `local/` | Runs the real handlers against DynamoDB Local + MinIO in Docker |

---

## 3. Adding a feature: the checklist

### A new API route

1. Write the handler in `backend/src/handlers/<name>.ts`. Copy the shape of an existing one (`add-case-event.ts` is a good model): call `requireAuthContext` first, find the case with `findCaseForCaller`, return through the helpers in `http/responses.ts`.
2. **Ledger writes go through `appendCaseEvent()` only** (in `db/case-store.ts`). It enforces the state machine and the hash chain. Never `PutItem` an event directly.
3. A new event type must be added to `CaseEventType` in `backend/src/domain/types.ts`. If it moves the case to a new state, also add it to `TRANSITIONS` in `state-machine/case-state-machine.ts`. Add tenant/staff wording for it in `frontend/src/components/Timeline.tsx`.
4. New kinds of stored data get key helpers in `db/keys.ts`. Pick a sort-key prefix that doesn't clash with the `EVENT#`, `ATTACHMENT#` or `DEADLINE#` queries.
5. Register the route in `infra/lib/api-construct.ts` with `this.route(...)`:
   - `authorizer`: `tenantAuthorizer`, `landlordAuthorizer`, or `dualPoolAuthorizer` for either.
   - `grantTable`: use `'readwrite'` for anything that calls `appendCaseEvent`, because it reads before it writes. A real deploy has failed on this before; the mocked tests don't catch it.
   - Update and delete permissions on the table are denied on purpose. Don't add them.
6. Add the same route to `local/server.ts` so local testing keeps working.
7. Write tests in `backend/test/`.

### A new AI feature

- Call the model through `invokeClaude()` in `backend/src/ai/bedrock.ts`. Never hard-code a model ID: the Lambda reads `BEDROCK_MODEL_ID`, which infra sets per region.
- Check the output against a fixed format and run the guardrails in `ai/guardrails.ts`. The AI must **never** judge how serious a hazard is (spec section 7).
- When the model fails, times out or gives bad output, write an `ai_skipped` event with a `feature` name and a reason, and let the user carry on. AI must never block a report.
- Record `modelId`, `promptVersion` and `inputHash` in the ledger event.
- In infra, pass `env: aiEnv` and add the new Lambda to the `aiFns` array so it gets the Bedrock permissions.
- Only JPEG, PNG, GIF and WebP images can go to the model (not HEIC), each at most 3.75 MB.

### Frontend

- Read settings only through `import.meta.env['VITE_*']`. The settings are baked in when the site is built (section 5, Step 3).
- Copy the existing components and CSS classes. Keep controls at least 52px tall and the AA colour contrast.

---

## 4. Check before deploying

```bash
npm install
npm test            # backend; must all pass
npm run typecheck   # backend + infra + frontend; must be clean
```

`npm run lint` doesn't work yet: no ESLint config file exists. Either add an `eslint.config.js` (the ESLint 9 format) as its own task, or skip lint.

**Optional end-to-end check without AWS:** run `./local/run.sh` in one terminal and `./local/run-frontend.sh` in another, then open http://localhost:5173. Docker must be running. AI calls fail locally (no Bedrock) and are recorded as `ai_skipped`, which is expected.

---

## 5. Deploying

### Step 1: Pick the account. Ask the user every time.

Ask which AWS account to deploy to. Don't assume. Then go to **5a** (the existing account) or **5b** (a new one).

#### 5a. The owner's existing account

- AWS CLI profile: **`housingledger`**, region `ap-southeast-2`. If it doesn't exist on this machine yet, create it (section 6) and confirm the account ID with the user.
- The stack is `HousingLedger-dev` in **ap-southeast-2 (Sydney)**, deployed with `allowNonUkRegion=true`, so fake data only.
- This account uses AWS's newer sign-up type, which is **locked to one region (Sydney)**. Anything created in another region fails with `AccessDenied ... explicit deny in a service control policy`. See `docs/BLOCKER-region.md`.

#### 5b. A new AWS account

1. Ask the user which **profile name** and **region** they want. If the data will ever be real, the region must be `eu-west-2`.
2. Create the profile and sign in (section 6):
   ```bash
   aws configure set region <region> --profile <name>
   aws login --profile <name>
   ```
3. Make sure the account is right before doing anything else:
   ```bash
   aws sts get-caller-identity --profile <name>
   ```
   Tell the user the account ID it prints and get their confirmation.
4. Prepare the account for CDK. This is needed once per account and region:
   ```bash
   cd infra
   npx cdk bootstrap aws://<account-id>/<region> --profile <name> \
     -c budgetAlertEmail=<email> -c region=<region> [-c allowNonUkRegion=true]
   ```
5. In the Bedrock console for that region, open **Model catalog → Claude Haiku 4.5** and submit Anthropic's **use case details** form. **Only the user can do this.** Until then every AI call fails with `Model use case details have not been submitted`.
6. If the region isn't covered by `infra/lib/bedrock-model.ts`, add it there.
7. This is a **first deploy, so it takes two passes** (see Step 3).

### Step 2: Set the deploy variables

```bash
export AWS_PROFILE=<profile>               # housingledger for the existing account
export CDK_DEFAULT_ACCOUNT=<account-id>
export CDK_DEFAULT_REGION=<region>         # ap-southeast-2 for the existing account
```

For an **existing stack**, get the budget alert email from what's already deployed. **Never guess it.** A different value deletes the live email subscription; `cdk diff` shows this as `[-] AWS::SNS::Subscription ... destroy`.

```bash
EMAIL=$(aws sns list-subscriptions \
  --query "Subscriptions[?contains(TopicArn,'housingledger-budget-alerts')].Endpoint|[0]" --output text)
```

For a **new account**, ask the user which email should get budget alerts.

### Step 3: Build the frontend with the live stack's settings

The frontend has the API URL and Cognito IDs built in. `frontend/.env` may hold placeholders, and you may be blocked from reading it. The reliable way is to export the values from the stack outputs; Vite prefers these over `.env`.

```bash
O=$(aws cloudformation describe-stacks --stack-name HousingLedger-dev --query 'Stacks[0].Outputs' --output json)
get(){ python3 -I -c "import json,sys;print(next(o['OutputValue'] for o in json.loads(sys.argv[1]) if o['OutputKey'].startswith(sys.argv[2])))" "$O" "$1"; }
export VITE_API_BASE_URL=$(get ApiApiUrl) \
       VITE_TENANT_USER_POOL_ID=$(get TenantUserPoolId) \
       VITE_TENANT_USER_POOL_CLIENT_ID=$(get TenantUserPoolClientId) \
       VITE_LANDLORD_USER_POOL_ID=$(get LandlordUserPoolId) \
       VITE_LANDLORD_USER_POOL_CLIENT_ID=$(get LandlordUserPoolClientId) \
       VITE_LOCAL_AUTH=false
npm run build --workspace frontend
grep -c "$(echo $VITE_API_BASE_URL | cut -d/ -f3)" frontend/dist/assets/index-*.js   # must be ≥1
```

**First deploy to a new account:** there are no outputs yet. Build once with placeholders (`cp frontend/.env.example frontend/.env`), deploy, then run this step and deploy a second time.

### Step 4: Preview, confirm, deploy

```bash
cd infra
CTX="-c budgetAlertEmail=$EMAIL -c region=$CDK_DEFAULT_REGION -c allowNonUkRegion=true"
npx cdk diff $CTX                 # show the user what will change
npx cdk deploy $CTX --require-approval never --outputs-file cdk-outputs.json
```

Read the diff before deploying. Stop and ask the user if it **deletes** (`[-]`) or **replaces** a DynamoDB table, an S3 bucket, a user pool or an SNS subscription. Replacing the `Custom::CDKBucketDeployment` is normal; that's how the site files get uploaded.

Leave out `allowNonUkRegion=true` only when deploying to `eu-west-2`.

### Step 5: Check it works

```bash
# Routes exist (401 = needs login, which is correct; 404 = route missing)
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$VITE_API_BASE_URL/cases/x/ai-summary"

# Bedrock works from this account
aws bedrock-runtime invoke-model --model-id <prefix>.anthropic.claude-haiku-4-5-20251001-v1:0 \
  --body '{"anthropic_version":"bedrock-2023-05-31","max_tokens":10,"messages":[{"role":"user","content":"Reply OK"}]}' \
  --cli-binary-format raw-in-base64-out /tmp/out.json && cat /tmp/out.json

# The live site serves the new build
curl -s <FrontendSiteUrl>/ | grep -oE 'assets/index-[^"]+\.js'
```

To debug a Lambda, find it with `aws lambda list-functions --query "Functions[?starts_with(FunctionName,'HousingLedger-dev')].FunctionName"`, then run `aws logs tail /aws/lambda/<name> --since 1h`.

Tell the user what you verified and what you couldn't. A full signed-in run-through as tenant and landlord needs a real person.

---

## 6. AWS sign-in

- `aws login --profile <name>` opens the browser. The user approves while the command keeps running, and the CLI stores a short-lived session, a few hours, in `~/.aws/login/cache/`.
- **Run it in the background, or ask the user to run it in their own terminal.** It waits for the browser approval and sometimes asks a y/n question, for example when the profile is already linked to a different account. A command that can't take keyboard input dies at that question.
- The account is whichever one the browser is signed in to when the user approves. The profile only sets which region's sign-in page opens.
- If you see "Your session has expired", run `aws login --profile <name>` again.
- **Never use `aws configure`** to enter access keys, and never create long-lived keys.

---

## 7. Traps already hit

| Symptom | Cause | Fix |
|---|---|---|
| Bedrock: `The provided model identifier is invalid` | The model profile (`eu.`, `au.`, `us.`) doesn't match the region it's called from | `infra/lib/bedrock-model.ts` maps region to profile. Add the region there |
| Bedrock: `Model use case details have not been submitted` | One-time Anthropic form not submitted for this account | The user submits it in the Bedrock console |
| Bedrock: `Your account is currently being verified` | Brand-new account | Wait up to about 2 hours |
| `AccessDenied ... explicit deny in a service control policy` | This account type is locked to one region | Deploy only to the account's assigned region |
| `AccessDeniedException` on `dynamodb:GetItem` at runtime | Handler given `grantTable: 'write'` but it reads first | Use `'readwrite'` |
| `Dynamic require of 'node:https' is not supported` | Lambda bundled as ESM | Keep `format: CJS` in `lambda-factory.ts` |
| Diff shows `[-] AWS::SNS::Subscription ... destroy` | Wrong `budgetAlertEmail` | Use the email from the live stack (Step 2) |
| Site loads but sign-in fails / calls localhost | Frontend built without the stack's settings | Section 5, Step 3 |
| CDK: `Region "…" is outside the UK` | The UK guard | `-c allowNonUkRegion=true` (fake data only) or deploy to `eu-west-2` |
| `package-lock.json` full of a non-npmjs registry URL | The machine's `~/.npmrc` points at a private mirror | Keep `registry.npmjs.org` addresses in the lockfile; don't commit another registry's URLs |

---

## 8. Git

- Remote: `git@github.com:Pavanyeluri11/Housing-Ledger.git`, branch `main`.
- Before every commit, run `git status` and check that `.env`, `cdk-outputs.json`, `cdk.out/` and `.claude/` aren't listed.
