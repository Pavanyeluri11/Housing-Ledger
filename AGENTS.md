# AGENTS.md: working on and deploying HousingLedger

This is for an AI coding agent (or a developer) picking up this repo. It
covers how to change the code safely, check it, and deploy it to AWS, either
the owner's existing account or a new one they ask for.

Read `README.md` for what the product does and `docs/DECISIONS.md` for why
it's built this way. `docs/product/ROADMAP.md` lists what's built and
what's next. This file covers how to work, and the traps already hit.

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
| `backend/src/handlers/` | One Lambda per API route, plus three scheduled jobs (deadline warnings, auto-close sweep, daily anchor sweep) |
| `backend/src/ai/` | Bedrock calls (`bedrock.ts`), guardrails, the 3 AI features |
| `backend/src/db/` | DynamoDB single-table access. `keys.ts` is the **only** place keys are built |
| `backend/src/state-machine/` | Allowed case state transitions |
| `backend/src/ledger/` | The hash chain (RFC 8785 + SHA-256). Don't change the hashing; it would break verification of existing records |
| `backend/src/evidence-pack/` | HL-008: the evidence pack ZIP (`build-pack.ts`), the plain-English wording (`case-history.ts`), PDF drawing (`pdf.ts`), duty table (`duty-table.ts`) and anchor selection (`anchors.ts`). Pure; the handler loads the data |
| `verifier/` | HL-008: the offline verifier shipped in every pack. `verifier-core.mjs` (no imports, no network) is also what the backend tests run |
| `backend/src/anchoring/` | HL-009: the Merkle root (`merkle.ts`) and the anchor document shape (`anchor.ts`) the daily anchor sweep writes outside DynamoDB |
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
4. **Never use `UpdateCommand` or `DeleteCommand`** (or `UpdateItem`/`DeleteItem`) anywhere in `backend/src`. IAM denies both on the table for every app role, so they pass the mocked tests and then fail in AWS with `AccessDenied`. To change an item, read it and write the whole item back with `PutCommand`, adding a `ConditionExpression` if two requests could race (see `redeemInvite` in `db/invite-store.ts`). To "remove" one, overwrite it with a status such as `superseded` and filter it out when reading.
   - Corrections are new events, never edits: e.g. `reclassified` (HL-015) supersedes `classified`. Code that needs "the classification now" must use the latest of the two (`currentClassification` in `state-machine/reclassify.ts`), not the first `classified` event.
5. New kinds of stored data get key helpers in `db/keys.ts`. Pick a sort-key prefix that doesn't clash with the `EVENT#`, `ATTACHMENT#` or `DEADLINE#` queries.
6. Register the route in `infra/lib/api-construct.ts` with `this.route(...)`:
   - `authorizer`: `tenantAuthorizer`, `landlordAuthorizer`, or `dualPoolAuthorizer` for either.
   - `grantTable`: use `'readwrite'` for anything that calls `appendCaseEvent`, because it reads before it writes. A real deploy has failed on this before; the mocked tests don't catch it.
   - Update and delete permissions on the table are denied on purpose. Don't add them.
7. Add the same route to `local/server.ts` so local testing keeps working.
8. Write tests in `backend/test/`.

### Changing the compliance rules

- Rule sets are data in `backend/src/clock/rule-sets/`. A new legal phase is a **new** rule-set file with a new `version`; never edit a published rule set, because old cases are recomputed with the rule set they were opened under.
- Register a new set in `clock/select-rule-set.ts`. `selectRuleSet` picks by awareness time; `ruleSetByVersion` is what every recompute uses (via the `rule_set_version` in the `submitted` event).
- Every statutory rule needs `source_url` and `source_section`. A test fails if one is missing. Product targets set `isProductTarget: true` and must never be called a "legal deadline".
- Hazards: new cases store `hazard_category`; old cases keep `hazard_type`, mapped by `LEGACY_HAZARD_TO_CATEGORY` in `domain/types.ts`. Adding a category is a code change only, with no table or key change.

### A new AI feature

- Call the model through `invokeClaude()` in `backend/src/ai/bedrock.ts`. Never hard-code a model ID: the Lambda reads `BEDROCK_MODEL_ID`, which infra sets per region.
- Check the output against a fixed format and run the guardrails in `ai/guardrails.ts`. The AI must **never** judge how serious a hazard is (spec section 7).
- When the model fails, times out or gives bad output, write an `ai_skipped` event with a `feature` name and a reason, and let the user carry on. AI must never block a report.
- Record `modelId`, `promptVersion` and `inputHash` in the ledger event.
- In infra, pass `env: aiEnv` and add the new Lambda to the `aiFns` array so it gets the Bedrock permissions.
- Only JPEG, PNG, GIF and WebP images can go to the model (not HEIC), each at most 3.75 MB.

### Opening events and awareness (HL-002)

- A case opens with either `submitted` (tenant app) or `case_opened` (staff-logged). Code that needs "the opening event" (rule-set version, awareness time) must use `openingEventOf()` / `awarenessAtOf()` in `domain/types.ts`, never `events.find(e => e.event_type === 'submitted')`.
- For `case_opened`, the clocks count from `payload.awarenessAt`, not the event's `at` (the entry time). A `Deadline` carries `startedAt`; use it rather than the start event's `at`.
- Don't add tenant contact details or reporter names to a staff-logged report without an owner decision (DECISIONS.md D14).
- `backend/test/fake-table.ts` is an in-memory table for end-to-end handler tests; it rejects Update/Delete like IAM does.

### Written summaries (HL-005)

- The template is `backend/src/notifications/written-summary-template.ts`. It has **no imports**, because the frontend imports it for the live preview; keep it that way (hashing is in `written-summary-hash.ts`). Any wording change needs a new `WRITTEN_SUMMARY_TEMPLATE_VERSION`.
- The server renders the letter; never accept letter text from the client for `summary_sent`.
- New Phase 2 cases use rule set `awaab-phase2-2026-11-30-r2` (per-investigation summary, `works_completed_notice`). Cases opened earlier keep `awaab-phase2-2026-11-30`; don't edit it.
- A clock counts a summary when it was given (`effectiveAtOf()` in `domain/types.ts`), not when it was logged.

### Email notifications (HL-016)

- Send through `services/report-notifications.ts`: `trySend()` never throws and caps each send at 4 s; `recordEmailOutcome()` writes `email_delivered` (with `ses_message_id`) or `email_failed` (with the error name). **Email must never block or fail the action that triggered it.**
- Don't write email addresses into the ledger (it can't be corrected or erased); record the recipient's role (`repairs_inbox`, `tenant`, `staff`).
- A Lambda that sends email needs `SES_FROM_ADDRESS` in its env and `sesSendStatement(...)` in `extraStatements`.
- The SES sender identity is a CDK `aws_ses.EmailIdentity` in `housingledger-stack.ts`. **Never verify identities or request SES production access with the AWS CLI**; those are the owner's steps (README "Email (SES) and the sandbox"). While the account is in the SES sandbox, every recipient must be verified too, so `email_failed` with `MessageRejected` is expected for unverified addresses.

### Staff roles and case ownership (HL-007)

- Roles are `admin`, `staff`, `viewer` (read-only), plus `tenant`. **Check roles only through `backend/src/auth/roles.ts`** (`READ_ROLES`, `WRITE_ROLES`, `ADMIN_ROLES`, `requireCaseWrite`, `actorRoleFor`) or `requireMembership`. `requireMembership` throws `ReadOnlyRoleError` for a viewer on a route that doesn't list `viewer`; every handler maps it to `readOnly()` (403) **before** its `ForbiddenError` mapping.
- A new write route must deny viewers and be added to the viewer table in `backend/test/staff-roles.test.ts`; a test fails if an infra `POST` route has no viewer-403 case.
- Old memberships with no recognised role read as `staff` (`normaliseRole`, DECISIONS D16). Don't run a migration.
- Case owner = `assignee_user_id` on the case (not `owner_user_id`, which is the tenant of an unlinked case), cached by `appendCaseEvent` from `case_owner_assigned`.
- Staff invites go through Cognito `AdminCreateUser` (its own email). Never store the invited email.

### Daily hash anchoring (HL-009)

- The daily anchor sweep (`backend/src/handlers/daily-anchor-sweep.ts`, scheduled in `infra/lib/scheduling-construct.ts`) only **reads** case hashes (`loadCaseChainTailHash` / `listCaseIdsForOrg` in `db/case-store.ts`) and writes to the separate anchor bucket. It never writes a ledger event; `appendCaseEvent()` stays the only ledger writer.
- The anchor's shape is a stable contract for HL-008's offline verifier — don't change the fields in `backend/src/anchoring/anchor.ts`'s `AnchorDocument` without checking whether HL-008 depends on them. The leaf order (`cases` sorted by `caseId`) must stay fixed, or past anchors' Merkle roots become unreproducible.
- `rfc3161` is always `null` for now (no vendor chosen, DECISIONS D17). Adding a real token later is a one-line fill-in in `buildAnchorDocument`, not a new field.
- Both daily sweeps (auto-close and anchor) find every org themselves: `orgIdsForSweep()` in `db/org-store.ts` merges `listAllOrgIds()` (a paginated Query on GSI2, `GSI2PK = 'ORGLIST'`, `GSI2SK = 'ORG#<orgId>'`, written on the org META record by `createOrganisation`) with any `orgIds` still in the EventBridge input. New orgs need no config change and no redeploy (DECISIONS D20). `pilotOrgIds` is now optional and only adds extra ids. Never use a table Scan in app code for this.
- **Orgs created before D20** have no `ORGLIST` entry. Run the one-off backfill (idempotent; dry run first, and only with the owner's go-ahead, since it writes to the live table):
  ```bash
  export AWS_PROFILE=housingledger AWS_REGION=eu-west-2   # table name is fixed in infra/lib/data-construct.ts
  npx tsx scripts/backfill-org-index.ts --table housingledger --dry-run   # prints what it would add
  npx tsx scripts/backfill-org-index.ts --table housingledger             # writes; re-running changes nothing
  ```
  It Scans for `SK = ORG#META` (fine for a one-off script, never in app code), then read-then-`PutCommand`s each record with the two GSI2 attributes added and `ConditionExpression: attribute_exists(PK) AND attribute_not_exists(GSI2PK)`.

### Evidence pack and offline verifier (HL-008)

- **Layout (D21):** the ZIP root holds only `READ-ME-FIRST.txt`, `timeline.pdf`, `photos-and-documents/` (files named `<date> photo <n>.<ext>`) and `technical-proof/` (`README.txt`, `verify.html`, `manifest.json`, `ledger.json`, `duties.json`, `anchors/`). Manifest paths are from the ZIP root and keep each file's internal `attachmentId`, which is how the checker matches a readable file name to its sealed hash.
- **`timeline.pdf` is for non-experts.** All its wording comes from `case-history.ts` (copied from the idea of `Timeline.tsx`'s EVENT_COPY/bodyFor, not imported). Never put a hash, seal, "ledger", event-type code or entry number in it; a test checks every string the PDF draws. A new event type that should appear in the story needs a sentence in `storySentence()`.
- The checker's page leads with "Nothing has been changed" or "Something has been changed or is missing: ..." (each check has a plain `plain` text and an expert `detail`); codes live under "Details for experts".
- The pack builder is pure (`backend/src/evidence-pack/`); the handler only loads data. The duty table must come from `computeDeadlines` (via `buildDutyTable`), never a second calculation.
- `verifier/verifier-core.mjs` must stay import-free and network-free (no `fetch`, no CDN). It re-implements JCS, the hash chain and the Merkle root; if any of those change in the backend, change it here too, or old packs stop verifying.
- After editing anything in `verifier/`, run `node verifier/build.mjs`. It rewrites `verifier/verify.html` and `backend/src/evidence-pack/verifier-html.generated.ts` (bundled into the Lambda). A test fails if they're stale.
- The export Lambda has 1024 MB and 28 s, writes only to `evidence-packs/*` in the upload bucket, and only reads the anchor bucket (`anchors/*`).
- Packs are downloaded through a presigned link because a pack can exceed API Gateway's 6 MB limit; the frontend uses `EvidencePackButton`, never a plain link (the route needs the sign-in token).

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

- AWS CLI profile: **`housingledger`**, region `eu-west-2` (London). If it doesn't exist on this machine yet, create it (section 6) and confirm the account ID with the user.
- The stack is `HousingLedger-dev` in **eu-west-2 (London)**, deployed without `allowNonUkRegion` (DECISIONS.md D23). Deploy with `scripts/deploy-env.sh` (bash); it does Steps 2 and 3 for you (see section 9).
- The account uses AWS's newer sign-up type with advanced features on. A region policy (SCP "RegionFloor") allows only some regions; London is allowed. Anything in a blocked region fails with `AccessDenied ... explicit deny in a service control policy`.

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
export CDK_DEFAULT_REGION=<region>         # eu-west-2 for the existing account
```

For an **existing stack**, get the budget alert email from what's already deployed. **Never guess it.** A different value deletes the live email subscription; `cdk diff` shows this as `[-] AWS::SNS::Subscription ... destroy`.

```bash
EMAIL=$(aws sns list-subscriptions \
  --query "Subscriptions[?contains(TopicArn,'housingledger-budget-alerts')].Endpoint|[0]" --output json \
  | python3 -I -c "import json,sys;print(json.load(sys.stdin) or '')")
case "$EMAIL" in *[[:space:]]*|None*|"") echo "email lookup failed: stop";; *@*) echo "email ok";; esac
```

Use `--output json` as above. With `--output text`, this query has returned `None` plus a newline plus the email, and that value deletes the live subscription.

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
CTX=(-c "budgetAlertEmail=$EMAIL" -c "region=$CDK_DEFAULT_REGION")   # add -c allowNonUkRegion=true outside eu-west-2
npx cdk diff "${CTX[@]}"          # show the user what will change
npx cdk deploy "${CTX[@]}" --require-approval never --outputs-file cdk-outputs.json
```

Read the diff before deploying. Stop and ask the user if it **deletes** (`[-]`) or **replaces** a DynamoDB table, an S3 bucket, a user pool or an SNS subscription. Replacing the `Custom::CDKBucketDeployment` is normal; that's how the site files get uploaded.

Add `allowNonUkRegion=true` only when deploying outside `eu-west-2` (fake data only).

`CTX` is an array because zsh (the macOS default) does not split an unquoted `$CTX` into words. A plain string is passed as one argument and trips the UK-region guard.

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
| `AccessDenied ... explicit deny in a service control policy` | The account's region policy blocks that region | Deploy to eu-west-2, or ask the owner to allow the region |
| `AccessDenied` on `dynamodb:UpdateItem`/`DeleteItem`, or an invite wrongly says "used its maximum number of times" | App code used `UpdateCommand`/`DeleteCommand`, which IAM denies | Read and re-`Put` the item (section 3, step 4) |
| `AccessDeniedException` on `dynamodb:GetItem` at runtime | Handler given `grantTable: 'write'` but it reads first | Use `'readwrite'` |
| `Dynamic require of 'node:https' is not supported` | Lambda bundled as ESM | Keep `format: CJS` in `lambda-factory.ts` |
| Diff shows `[-] AWS::SNS::Subscription ... destroy` | Wrong `budgetAlertEmail` | Use the email from the live stack (Step 2) |
| Diff shows `Address: "None"` / `ses:FromAddress: "None"` | Email read with `--output text`, giving `None` plus the email | Read it with `--output json` (Step 2) |
| CDK: `Region "…" is outside the UK` even with `allowNonUkRegion=true` | zsh passed the unquoted `$CTX` as one argument | Use the `CTX=(...)` array (Step 4) |
| Site loads but sign-in fails / calls localhost | Frontend built without the stack's settings | Section 5, Step 3 |
| CDK: `Region "…" is outside the UK` | The UK guard | `-c allowNonUkRegion=true` (fake data only) or deploy to `eu-west-2` |
| Timeline shows "Email not sent", `MessageRejected` in the payload | SES sandbox: sender or recipient not verified | The owner verifies the addresses in the SES console (README "Email (SES) and the sandbox"). Don't do it from the CLI |
| `package-lock.json` full of a non-npmjs registry URL | The machine's `~/.npmrc` points at a private mirror | Keep `registry.npmjs.org` addresses in the lockfile; don't commit another registry's URLs |

---

## 8. Git

- Remote: `git@github.com:Pavanyeluri11/Housing-Ledger.git`, branch `main`.
- Before every commit, run `git status` and check that `.env`, `cdk-outputs.json`, `cdk.out/` and `.claude/` aren't listed.

---

## 9. Where things stand (update this when it changes)

Last updated 2026-12-31.

**Live:** one stack, `HousingLedger-dev`, in eu-west-2, AWS profile `housingledger`. Sydney is fully removed. Deploy with:

```bash
bash -c 'source scripts/deploy-env.sh && npm run build --workspace frontend && cd infra && npx cdk diff --strict "${CTX[@]}"'
bash -c 'source scripts/deploy-env.sh && npm run build --workspace frontend && cd infra && npx cdk deploy "${CTX[@]}" --require-approval never --outputs-file cdk-outputs.json'
```

**Built and deployed:** HL-001, 002, 005, 006, 007, 008, 009, 011, 015, 016, 017, plus Google sign-in (D22), everyday wording everywhere (D24) and the redesigned case history PDF with photos.

**Roadmap:** HL-003, 004, 013 and 014 are `proposed` (the owner approves them). HL-010 is parked; HL-012 is dropped.

**Product direction (owner):** a useful, simple app for tenants and housing staff, not a technical one. Drop features that don't help users. Every screen, email and the PDF use everyday words (D24); no legal or technical jargon.

**Owner to-dos (not code):**
- Rotate the Google sign-in client secret (in Secrets Manager `housingledger/dev/google-oauth`, eu-west-2), and keep the `-uk` sign-in domains in the Google client's redirect URIs.
- SES is in the sandbox: verify each recipient address in the SES console, or request production access.
- Before real tenants: legal check of the rules and letter wording, a DPIA (mention AI processing in EU regions), and the prod Object Lock mode and retention (D7).

**Spend:** the account runs on AWS credits. Budgets alert on usage before credits ($10 and $25) and after credits. Keep new features on pay-per-use services.

**Known gaps:** Microsoft sign-in for staff; API throttling, a locked-down CORS origin and WAF before launch; `npm run lint` has no config.

