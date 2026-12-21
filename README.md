# HousingLedger

A tamper-evident hazard reporting and **Awaab's Law** deadline tracker for UK
social housing tenants and landlords.

Tenants report damp, mould and other hazards with photo evidence. Landlords
get a case queue with a legal compliance clock that understands working days
and UK bank holidays. Every step of every case is written to a hash-chained
ledger, so anyone can later prove the record hasn't been quietly changed.

- Full product requirements: [`MVP-plan.md`](MVP-plan.md)
- Every design / judgment call and why: [`docs/DECISIONS.md`](docs/DECISIONS.md)
- Region / data-residency notes: [`docs/BLOCKER-region.md`](docs/BLOCKER-region.md)

---

## Contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [Repository layout](#repository-layout)
4. [Prerequisites](#prerequisites)
5. [Install, test, typecheck](#install-test-typecheck)
6. [Run locally (no AWS account needed)](#run-locally-no-aws-account-needed)
7. [Deploy to AWS](#deploy-to-aws)
8. [Updating a live deployment](#updating-a-live-deployment)
9. [Tearing down](#tearing-down)
10. [API reference](#api-reference)
11. [What's tamper-evident, and what isn't](#whats-tamper-evident-and-what-isnt)
12. [Troubleshooting](#troubleshooting)

---

## Features

| Area | What it does |
|---|---|
| **Tenant reporting** | Mobile-first report wizard: hazard type, description, health-risk flags, photo upload. Emergency hazards trigger an emergency banner. |
| **Landlord onboarding** | Create an organisation, add properties, generate invite codes / QR codes for tenants. |
| **Compliance clock** | Awaab's Law Phase 1 rule set, counted in UK working days (London time, bank holidays with a checked-in fallback). |
| **Deadline warnings** | EventBridge Scheduler fires one-off warnings before each deadline. A daily sweep (06:00 UTC) auto-closes eligible cases. |
| **Case state machine** | Enforced transitions (reported → acknowledged → investigated → made safe → …). Invalid moves are rejected. |
| **Hash-chained ledger** | Every event is SHA-256 hashed over RFC 8785 canonical JSON, chained to its predecessor. |
| **Verify** | `GET /cases/{id}/verify` recomputes the whole chain *and* re-hashes every attachment from S3. It reports the first mismatch. |
| **Evidence pack export** | One-click export of a case's full verified history. |
| **AI photo check** | Bedrock (Claude Haiku 4.5) checks each photo is usable as evidence and gives the tenant a short tip. Advisory only; it never blocks a report. |
| **AI report summary** | A short, neutral, staff-facing description of the tenant's answers and up to 4 photos, labelled "AI summary, check against photos". One per report. It never classifies or judges severity. |
| **AI written-summary draft** | Turns the staff's investigation findings into a draft Awaab's Law letter. Staff edit it and fill in `[PLACEHOLDERS]`; nothing is sent until they press Send. |
| **Cost guardrails** | AWS Budgets alerts at $10 / $25 plus a Bedrock spend alarm. |

## Architecture

```
          Browser (React SPA)
                │
     ┌──────────┴───────────┐
     │  CloudFront + S3     │  static site (frontend/dist)
     └──────────┬───────────┘
                │ HTTPS + Cognito JWT
     ┌──────────┴───────────┐
     │ API Gateway HTTP API │  dual-pool Lambda authorizer
     └──────────┬───────────┘
                │
        19 Lambda handlers (Node.js 22, TypeScript, esbuild-bundled)
         │          │            │             │
     DynamoDB      S3 uploads   EventBridge    Bedrock
   (single table) (Object Lock)  Scheduler   (photo check)
                                 + SES email
```

- **Auth:** two separate Cognito User Pools. The tenant pool has optional MFA; the landlord pool requires MFA. See DECISIONS D3.
- **Data:** one DynamoDB table, on-demand billing (D5). The upload bucket uses S3 Object Lock: Governance mode in `dev`, Compliance mode in `prod` (D7).
- **IaC:** a single AWS CDK stack, `HousingLedger-<stage>`.

## Repository layout

```
backend/    Lambda handlers + all business logic (TypeScript)
  src/
    domain/          shared types (HazardType, CaseState, CaseEventType, Rule, Deadline, ...)
    clock/           compliance clock: pure functions + bank-holiday / London-time handling
    ledger/          RFC 8785 canonicalisation + SHA-256 hash chain
    state-machine/   case state machine
    db/              DynamoDB / S3 repository modules (single-table design)
    auth/            Cognito JWT context + dual-pool Lambda authorizer
    ai/              Bedrock photo-quality check + guardrails
    notifications/   SES email templates
    services/        deadline recompute, scheduler, user/case lookup
    handlers/        one file per API route + the two scheduled Lambdas
  test/              Vitest unit + integration tests (aws-sdk-client-mock, no real AWS calls)

infra/      AWS CDK app (TypeScript)
  bin/app.ts         entry point: stage/region/context validation
  lib/
    housingledger-stack.ts        wires all constructs together + stack outputs
    auth-construct.ts             two Cognito User Pools
    data-construct.ts             DynamoDB table + S3 upload bucket (Object Lock)
    api-construct.ts              HTTP API, routes, least-privilege IAM per handler
    scheduling-construct.ts       EventBridge deadline warnings + daily auto-close sweep
    cost-guardrails-construct.ts  Budgets + Bedrock spend alarm
    frontend-construct.ts         S3 + CloudFront static hosting
    lambda-factory.ts             shared NodejsFunction settings

frontend/   React 18 + Vite + TypeScript SPA
  src/pages/        landing, tenant/landlord onboarding, report wizard, case list/detail
  src/components/   EmergencyBanner, DeadlineCountdown, Timeline, VerifyPanel, ...
  src/lib/          API client, Cognito auth (dual pool), local-auth stub

local/      Local UAT harness: DynamoDB Local + MinIO in Docker, plus an HTTP shim
            that runs the real, unmodified Lambda handlers on :4000

docs/       DECISIONS.md, BLOCKER-region.md
```

## Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| Node.js | **22 or later** | everything |
| npm | 10 or later | workspaces |
| Docker Desktop | any recent | local UAT stack only |
| AWS CLI v2 | recent | deploying |
| AWS CDK CLI | installed as a dev dependency; use `npx cdk` | deploying |

## Install, test, typecheck

From the repo root (npm workspaces install `backend`, `frontend`, `infra` and `local` together):

```bash
npm install
npm test            # backend test suite (174 tests, ~1 s, no AWS access needed)
npm run typecheck   # backend + infra + frontend
```

## Run locally (no AWS account needed)

This runs the **real backend handler code** against DynamoDB Local and MinIO
(an S3-compatible store). No source changes and no mocks are involved. The
AWS SDK picks up `AWS_ENDPOINT_URL_DYNAMODB` / `AWS_ENDPOINT_URL_S3`
automatically.

**Terminal 1: backend**

```bash
./local/run.sh
```

This:
1. starts DynamoDB Local (`:8000`) and MinIO (`:9000`, console `:9001`) via `local/docker-compose.yml`
2. creates the table and upload bucket (`local/bootstrap.ts`)
3. serves the API on **http://localhost:4000** (`local/server.ts`) and prints every route

**Terminal 2: frontend**

```bash
./local/run-frontend.sh
```

Open **http://localhost:5173**.

In local mode (`VITE_LOCAL_AUTH=true`), sign-in goes through a local-only
stub (`POST /local-auth/login`) instead of Cognito. Pick a persona (tenant
or landlord) and enter any email. Sign-up, email confirmation and MFA are
**not** exercised locally. This gap is deliberate; everything after
"signed in" is real application code.

A typical walkthrough:
1. Sign in as a **landlord**, create an organisation, add a property, and generate a tenant invite code.
2. In a private window, sign in as a **tenant**, redeem the invite, and submit a hazard report with a photo.
3. Back as the landlord, open the case, add events, and click **Check record** to run the verify chain.

Stop everything with `Ctrl+C`, then `docker compose -f local/docker-compose.yml down`.

## Deploy to AWS

The app is deployed as a single CloudFormation stack, `HousingLedger-dev`.

### 1. Authenticate

```bash
aws login                    # or: aws sso login --profile <your-profile>
export AWS_PROFILE=<your-profile>
aws sts get-caller-identity  # confirm the right account
```

### 2. Bootstrap CDK (once per account/region)

```bash
cd infra
npx cdk bootstrap -c budgetAlertEmail=you@example.com -c region=<region> -c allowNonUkRegion=true
```

### 3. Context values

| Context key | Required | Default | Meaning |
|---|---|---|---|
| `budgetAlertEmail` | **yes** | – | Receives AWS Budgets alerts. Also the default SES sender. |
| `region` | no | `CDK_DEFAULT_REGION`, else `eu-west-2` | Target region |
| `stage` | no | `dev` | `dev` or `prod` |
| `allowNonUkRegion` | if region ≠ `eu-west-2` | – | Must be `true` to deploy outside London. **Fake data only** (UK GDPR; see `docs/BLOCKER-region.md`). |
| `sesFromAddress` | no | `budgetAlertEmail` | Sender for notification emails. Must be SES-verified. |
| `pilotOrgIds` | no | – | Comma-separated org IDs for pilot features |

### 4. First deploy (two passes)

The frontend needs the stack's outputs (API URL, user pool IDs) baked in at
build time, but the stack also uploads `frontend/dist`. So the first deploy
takes two passes.

**Pass 1: create the backend, with a placeholder frontend**

```bash
cp frontend/.env.example frontend/.env     # placeholders are fine for now
npm run build --workspace frontend

cd infra
npx cdk deploy \
  -c budgetAlertEmail=you@example.com \
  -c region=<region> \
  -c allowNonUkRegion=true \
  --outputs-file cdk-outputs.json
```

**Pass 2: point the frontend at the real stack and redeploy**

Copy the values from `infra/cdk-outputs.json` (or the CloudFormation console
**Outputs** tab) into `frontend/.env`:

```dotenv
VITE_API_BASE_URL=<ApiApiUrl… output>
VITE_TENANT_USER_POOL_ID=<TenantUserPoolId>
VITE_TENANT_USER_POOL_CLIENT_ID=<TenantUserPoolClientId>
VITE_LANDLORD_USER_POOL_ID=<LandlordUserPoolId>
VITE_LANDLORD_USER_POOL_CLIENT_ID=<LandlordUserPoolClientId>
```

Then:

```bash
npm run build --workspace frontend
cd infra && npx cdk deploy -c budgetAlertEmail=you@example.com -c region=<region> -c allowNonUkRegion=true
```

The site is served at the **`FrontendSiteUrl…`** output
(`https://<id>.cloudfront.net`). The deploy invalidates CloudFront
automatically.

> `frontend/.env` and `infra/cdk-outputs.json` are git-ignored. Never commit them.

### 5. Post-deploy checks

- **SES:** new accounts are in the SES sandbox, so verify the sender address (and recipients, while in the sandbox) in the SES console, or notification emails won't send.
- **Budgets:** confirm the subscription email AWS Budgets sends to `budgetAlertEmail`.
- **Bedrock (needed for all three AI features):** in the Bedrock console, open **Model catalog → Claude Haiku 4.5** and submit Anthropic's one-time **use case details** form. Until that's done every AI call fails with `Model use case details have not been submitted` and is logged as `ai_skipped`. Reports still work.
- **Model per region:** Haiku 4.5 is called through a geographic inference profile, chosen from the deploy region in `infra/lib/bedrock-model.ts` (`ap-southeast-2` → `au.`, `eu-*` → `eu.`, `us-*` → `us.`). The Lambdas get it as `BEDROCK_MODEL_ID`.

## Updating a live deployment

```bash
npm test && npm run typecheck
npm run build --workspace frontend                  # only if the frontend changed
cd infra
npx cdk diff   -c budgetAlertEmail=you@example.com -c region=<region> -c allowNonUkRegion=true
npx cdk deploy -c budgetAlertEmail=you@example.com -c region=<region> -c allowNonUkRegion=true
```

Lambda code is bundled from `backend/src` by esbuild during `cdk deploy`, so
there is no separate backend build step.

## Tearing down

```bash
cd infra
npx cdk destroy -c budgetAlertEmail=you@example.com -c region=<region> -c allowNonUkRegion=true
```

In `dev`, the table and bucket use `RemovalPolicy.DESTROY`. Objects under
S3 Object Lock (Governance mode) may need to be removed in the console by a
principal with `s3:BypassGovernanceRetention` before the bucket can be
deleted. In `prod`, data resources are retained on purpose.

## API reference

Every route requires a Cognito JWT. **T** = tenant pool, **L** = landlord pool, **T/L** = either.

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/orgs` | L | Create an organisation |
| POST | `/orgs/{orgId}/properties` | L | Add a property |
| POST | `/orgs/{orgId}/properties/{propertyId}/invites` | L | Create a tenant invite |
| POST | `/invites/redeem` | T | Redeem an invite code |
| GET | `/me/report-destination` | T | Which org/property the tenant reports to |
| POST | `/cases` | T | Submit a hazard report |
| GET | `/cases` | T/L | List cases visible to the caller |
| GET | `/cases/{caseId}` | T/L | Case detail + deadlines |
| GET | `/cases/{caseId}/events` | T/L | Ledger events |
| POST | `/cases/{caseId}/events` | T/L | Append an event (state-machine enforced) |
| GET | `/cases/{caseId}/verify` | T/L | Recompute hash chain + attachment hashes |
| GET | `/cases/{caseId}/evidence-pack` | T/L | Export the evidence pack |
| POST | `/cases/{caseId}/attachments/presign` | T/L | Presigned S3 upload URL |
| POST | `/cases/{caseId}/attachments/confirm` | T/L | Confirm upload, record its SHA-256 |
| POST | `/cases/{caseId}/attachments/{attachmentId}/ai-check` | T/L | AI photo-quality check |
| POST | `/cases/{caseId}/ai-summary` | T/L | AI report summary (generated once, then cached; only staff get the text) |
| POST | `/cases/{caseId}/written-summary/draft` | L | AI draft of the written summary (case must be `investigated`) |

Scheduled (not HTTP): `deadline-warning-tick` (EventBridge Scheduler, one-off per deadline) and `auto-close-sweep` (daily, 06:00 UTC).

## What's tamper-evident, and what isn't

Every ledger event is hashed with its predecessor's hash
(`backend/src/ledger/hash-chain.ts`), using RFC 8785 canonical JSON so the
exact bytes being hashed are reproducible forever. `GET /cases/{id}/verify`
recomputes the whole chain and every attachment's SHA-256 against a fresh
read of S3, and reports the first entry that doesn't match. This is tested
directly against tampering, splicing and file-swap attacks
(`backend/test/verify-case-handler.test.ts`).

What it does **not** claim: an AWS account administrator with full IAM
access could, in principle, delete and recreate items with different
content. IAM denies `UpdateItem`/`DeleteItem` on the ledger table for every
application Lambda role, but it can't stop a sufficiently privileged
principal from using `PutItem` to overwrite. The overwrite-prevention
discipline (`attribute_not_exists` conditional writes) lives in application
code, not IAM, because IAM can't express "this write must be conditional."
The verify endpoint is what makes such tampering *detectable*.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Region "…" is outside the UK` on synth/deploy | Pass `-c allowNonUkRegion=true` (fake data only) or deploy to `eu-west-2`. |
| `budgetAlertEmail context value is required` | Add `-c budgetAlertEmail=you@example.com`. |
| CDK fails at `FrontendConstruct` / asset not found | Run `npm run build --workspace frontend` first so `frontend/dist` exists. |
| `Your session has expired` | `aws login` (or `aws sso login`) again. |
| Sudden `AccessDenied` on things that worked before | Check whether the account's spend limit has paused it (AWS Settings → Billing). |
| Frontend loads but sign-in fails | `frontend/.env` still has placeholders. Redo deploy pass 2. |
| `global is not defined` in the dev server | Already handled in `frontend/vite.config.ts` (`global: 'globalThis'`). Make sure you're on the committed config. |
| AI features always show "not available" | Check the case timeline for `ai_skipped` and its `reason`. `model_error` usually means the Bedrock use-case form hasn't been submitted (see Post-deploy checks). |
| Local: `run.sh` hangs on "waiting for DynamoDB Local" | Docker Desktop isn't running, or ports 8000/9000 are taken. |
