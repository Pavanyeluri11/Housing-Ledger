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
| **Tenant reporting** | Mobile-first report wizard: plain-English hazard options (each maps to an Awaab's Law hazard category plus an "I think this is an emergency" flag), description, health-risk flags, photo upload. Emergency options trigger an emergency banner. |
| **Staff-logged reports** | **Log a report** on the dashboard records a hazard that reached the landlord any other way: phone, email, letter, a staff visit, a contractor, a representative, a solicitor's letter of claim ("Day Zero") or the Ombudsman/Regulator. Staff enter when the landlord became aware; the clocks count from that, not from the entry time. Logging more than 1 working day late needs a reason. The timeline shows both "Landlord aware" and "Logged in HousingLedger". Staff can attach photos and PDFs. **Link a tenant** creates an invite tied to the case, so the tenant can follow it later. The queue shows and filters by channel. |
| **Staff accounts, roles and case ownership (HL-007)** | Admins invite colleagues from **Staff and roles** by email with a role: **admin** (everything, plus invites and roles), **staff** (works cases) or **viewer** (read-only: cases and evidence packs, for auditors and boards; 403 on every write). Cognito sends the invite with a temporary password; MFA (authenticator app) is still required. Every open case shows its **owner**; **Assign to me** or pick an admin/staff member. The queue filters **My cases** and **Unassigned**, and flags open cases with no owner for more than 1 working day. Ownership is a `case_owner_assigned` ledger event (user ids only); a change after a missed deadline is marked on the timeline. |
| **Landlord onboarding** | Create an organisation. The **Properties** page (from the dashboard) lists properties, adds one, creates a tenant invite code (shown once, with a copy button) and shows each invite's uses left and expiry, with **Revoke**. |
| **Compliance clock** | Awaab's Law rule sets as versioned data: Phase 1 (`awaab-phase1-2025-10-27`) and Phase 2 (`awaab-phase2-2026-11-30`: 8 significant hazard categories, emergencies for any HHSRS hazard, supplementary preventative work begin within 5 working days with a 12-week backstop). The rule set is chosen by the awareness time and stored on the case. Counted in UK working days (London time, bank holidays with a checked-in fallback). Each statutory deadline links to its guidance section; product targets are labelled as such. Not yet legally reviewed. |
| **Email notifications** | On every new report, the org's repairs inbox gets an email with the case reference, hazard, whether the tenant reported it as an emergency (`EMERGENCY` first in the subject), the first deadline and a link; the tenant gets a receipt. Deadline warnings (50%/80%) and breaches go to the repairs inbox and active staff. Email never blocks a report: each send is written to the ledger as `email_delivered` (SES message ID) or `email_failed` (error name). |
| **Deadline warnings** | EventBridge Scheduler fires one-off warnings before each deadline. A daily sweep (06:00 UTC) auto-closes eligible cases. |
| **Correcting a classification** | Staff can "Change classification" (with a required reason) until an investigation is logged. The correction is a new `reclassified` ledger event; the original classification stays. Deadlines count from the original report, so a correction can't buy extra time (needs legal confirmation, DECISIONS D13). |
| **Case state machine** | Enforced transitions (reported → acknowledged → investigated → made safe → …). Invalid moves are rejected. |
| **Hash-chained ledger** | Every event is SHA-256 hashed over RFC 8785 canonical JSON, chained to its predecessor. |
| **Verify** | `GET /cases/{id}/verify` recomputes the whole chain *and* re-hashes every attachment from S3. It reports the first mismatch. |
| **Daily hash anchoring (HL-009)** | A daily scheduled Lambda Merkle-roots every org's case chain-tail hashes and writes the root, with the per-case list it covers, to a separate Object Lock S3 bucket — outside the main table, so a later offline verifier (HL-008) can detect a whole-chain rewrite even if the rewritten chain is internally self-consistent. No external timestamping authority yet (DECISIONS D17). |
| **Evidence pack export (HL-008)** | One click builds a ZIP: a PDF whose first page is a duty-by-duty table (each statutory duty: due, done at, met / missed / not required, from the rule engine), the full timeline, the photos and documents as uploaded, `ledger.json`, the org's daily anchors, `manifest.json` (SHA-256 of every file) and `verify.html`, an offline checker. Anyone can open `verify.html` in a browser with no network: it recomputes the hash chain, the file hashes and the anchors, and names the first event or file that doesn't match. The export is recorded in the ledger with the pack's SHA-256. |
| **Link a complaint (HL-011)** | **Link a complaint** on the staff case page records a complaint's stage (1, 2 or Housing Ombudsman) and reference number only — never the complainant's name or contact details. It's informational: it doesn't start a clock or open a complaints case. It then prompts staff to reassess: "Change classification" if the case hasn't been investigated yet, or a short reassessment note otherwise. The complaint reference already appears in the evidence pack, since `ledger.json` and the PDF timeline cover every ledger event. |
| **AI photo check** | Bedrock (Claude Haiku 4.5) checks each photo is usable as evidence and gives the tenant a short tip. Advisory only; it never blocks a report. |
| **AI report summary** | A short, neutral, staff-facing description of the tenant's answers and up to 4 photos, labelled "AI summary, check against photos". One per report. It never classifies or judges severity. |
| **Written summary (HL-005)** | Staff fill in the government's written-summary template ([G1] 7.2) as structured fields: whether a significant or emergency hazard was found and what it is, each action with target dates to begin and complete (or why no action is needed), and how to contact the landlord. The server renders the letter, refuses it while any `[PLACEHOLDER]` or required content is missing, and records when, how (email, post, in person, text, left at home) and by whom it was **given**, with the SHA-256 of the exact text. The 3-working-day clock is met by the date given. One summary per investigation. If all works were completed within 3 working days, a **works-completed notice** marks the summary "not required". Tenants see the exact letter, and it prints cleanly. `/verify` re-hashes every letter. Wording not yet legally reviewed (DECISIONS D15). |
| **AI written-summary draft** | Fills sections 2 to 7 of the template (safety steps, staying safe, follow-up, fixing, preventing, somewhere else to stay) from the investigation notes. It never writes the finding or any date, leaves `[PLACEHOLDERS]` for staff, and keeps the severity-word guardrail. Nothing is given to the tenant until staff record it. |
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
                                 │
                          daily anchor sweep
                                 │
                          S3 anchor bucket (Object Lock, separate from uploads)
```

- **Auth:** two separate Cognito User Pools. The tenant pool has optional MFA; the landlord pool requires MFA. See DECISIONS D3.
- **Data:** one DynamoDB table, on-demand billing (D5). The upload bucket uses S3 Object Lock: Governance mode in `dev`, Compliance mode in `prod` (D7).
- **Anchoring (HL-009):** a daily scheduled Lambda Merkle-roots every org's case hashes and writes one small JSON anchor document to a second, separate Object Lock bucket, so the ledger's integrity claim doesn't rest solely on the main data store (see "What's tamper-evident, and what isn't" below, and DECISIONS D17).
- **IaC:** a single AWS CDK stack, `HousingLedger-<stage>`.

## Repository layout

```
backend/    Lambda handlers + all business logic (TypeScript)
  src/
    domain/          shared types (HazardType, CaseState, CaseEventType, Rule, Deadline, ...)
    clock/           compliance clock: pure functions + bank-holiday / London-time handling
    ledger/          RFC 8785 canonicalisation + SHA-256 hash chain
    anchoring/       HL-009: Merkle root over case hashes + the anchor document shape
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
| `pilotOrgIds` | no | – | Optional. Comma-separated extra org IDs for the daily auto-close and anchor sweeps. You don't need it: the sweeps find every org themselves (DECISIONS D20). Orgs created before that change need the one-off backfill in AGENTS.md first |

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

- **SES (email):** see [Email (SES) and the sandbox](#email-ses-and-the-sandbox) below. Until it's done, reports still work and each email is recorded as `email_failed`.

### Email (SES) and the sandbox

The stack creates an SES email identity for the sender (`sesFromAddress`, which defaults to `budgetAlertEmail`). On the first deploy that creates it, AWS emails that address a verification link. New AWS accounts are in the **SES sandbox**: SES only sends **to** verified addresses too, at most 200 emails a day.

One-time steps for the owner:

1. **Verify the sender.** Open the email from Amazon Web Services ("Email address verification request…") sent to the sender address and click the link within 24 hours. If it has expired, open the SES console in the deploy region → **Identities** → the address, which shows "Verification pending" or "Failed", and re-send the verification email from there.
2. **Verify each recipient while in the sandbox.** SES console → **Identities** → **Create identity** → **Email address**: add the organisation's repairs inbox (the `repairsEmail` the org was created with) and any test tenant or staff address, then click the link in each verification email. Unverified recipients show up in the case timeline as "Email not sent" (`MessageRejected`).
3. **Before real customers:** SES console → **Account dashboard** → **Request production access**. Only after AWS approves it can you email unverified addresses. (Not needed for fake-data testing.)

Check: submit a report as a tenant of the org; within a minute the repairs inbox gets "New hazard report HL-…", and the staff timeline shows "Email sent" with an SES message ID.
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
| GET | `/orgs/{orgId}/properties` | L | List the org's properties, each with its invites (status, uses left, expiry; never the code). Admin or staff |
| POST | `/orgs/{orgId}/properties` | L | Add a property (admin) |
| POST | `/orgs/{orgId}/properties/{propertyId}/invites` | L | Create a tenant invite (the code is returned only here). Optional `caseId` links the tenant to a staff-logged case on redemption |
| POST | `/orgs/{orgId}/properties/{propertyId}/invites/{inviteId}/revoke` | L | Revoke an invite. Admin or staff |
| POST | `/orgs/{orgId}/cases` | L | HL-002: staff log a report from any channel (`propertyId`, `channel`, `awarenessAt`, `awarenessReason` if more than 1 working day ago, `reportedBy.role`, `hazardCategory`, `reportedAsEmergency`, `description`, `householdFlags`). Admin or staff; another org's property is 404 |
| POST | `/orgs/{orgId}/staff-invites` | L | HL-007: invite a colleague `{ email, role }` (`admin`, `staff`, `viewer`). Admin only; sends Cognito's invite email; the email is not stored |
| GET | `/orgs/{orgId}/staff` | L | HL-007: the org's admin/staff/viewer members and the caller's own role. Any landlord role |
| POST | `/orgs/{orgId}/staff/{userId}/role` | L | HL-007: set a member's role `{ role }`. Admin only; the last admin can't be demoted |
| GET | `/me/orgs` | L | HL-007: the caller's organisations and role in each |
| POST | `/cases/{caseId}/owner` | L | HL-007: make an active admin/staff member of the org the case owner `{ assigneeUserId }`. Admin or staff |
| POST | `/invites/redeem` | T | Redeem an invite code (an invite made for a case also links the tenant to that case) |
| GET | `/me/report-destination` | T | Which org/property the tenant reports to |
| POST | `/cases` | T | Submit a hazard report (`hazardCategory` + `reportedAsEmergency`; the old `hazardType` is still accepted and mapped) |
| GET | `/cases` | T/L | List cases visible to the caller. Staff: `?orgId=` plus optional `status`, `channel` (`app` = tenant app) and `owner` (`me` or `unassigned`). Landlord rows include `assigneeUserId` and `unassignedOverdue` |
| GET | `/cases/{caseId}` | T/L | Case detail + deadlines (each with rule-set version, source link, product-target flag) |
| GET | `/cases/{caseId}/events` | T/L | Ledger events |
| POST | `/cases/{caseId}/events` | T/L | Append an event (state-machine enforced). `reclassified` takes `{ to, reason }` (reason at least 10 characters; staff only; before investigation). `summary_sent` takes the template contents `{ hazardFound, hazardLevel?, finding, sections, actions[{kind, description, targetBegin, targetComplete}], noActionReason?, landlordContact, complaintsProcess?, method, givenAt?, givenAtReason? }`; the server renders the letter and stores `summary`, `contentHash`, `templateVersion`, `givenBy`. `works_completed_notice` takes `{ summary, method, givenAt? }` and is accepted only if safety and preventative work were both completed within 3 working days. `complaint_linked` (staff only) takes `{ stage: 1 \| 2 \| 'ombudsman', reference, receivedAt }`; informational, no state change, no complainant identity stored |
| GET | `/cases/{caseId}/verify` | T/L | Recompute hash chain + attachment hashes + each written summary's `contentHash` |
| GET | `/cases/{caseId}/evidence-pack` | T/L | Build the evidence pack ZIP (HL-008). Returns `{ downloadUrl (5 min), fileName, sizeBytes, packSha256, chainValid, missingAttachments, anchorCount, auditRecorded, manifest }` |
| POST | `/cases/{caseId}/attachments/presign` | T/L | Presigned S3 upload URL (JPEG, PNG, HEIC; staff may also upload PDF) |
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

**Daily anchoring (HL-009)** narrows that gap. Once a day, a scheduled
Lambda (`backend/src/handlers/daily-anchor-sweep.ts`) takes every case's
current chain-tail hash, Merkle-roots them per org
(`backend/src/anchoring/merkle.ts`) and writes a small JSON "anchor"
document (`backend/src/anchoring/anchor.ts`) to a **separate** S3 bucket
with Object Lock — outside the DynamoDB table a privileged admin could
otherwise overwrite wholesale. An admin who rewrites a case's whole chain
after that day's anchor was written can make the new chain internally
self-consistent (so `/verify`'s own recomputation wouldn't catch it alone),
but the event at the anchored sequence number will no longer match the
hash an untouchable, pre-dated anchor already recorded for it — that
mismatch is what the offline verifier (HL-008, below) checks for. No
external timestamping authority is used yet (DECISIONS D17); the anchor
document has a reserved `rfc3161` field, set to `null`, for adding one
later without changing its shape.

**The offline verifier (HL-008).** Every evidence pack carries
`verify.html` (source in `verifier/`), a single self-contained page that
runs in a browser with no network access. It recomputes everything from the
pack's own bytes and trusts nothing the pack says about itself: each file's
SHA-256 against `manifest.json`; the ledger chain (naming the first event
that breaks); each photo against the SHA-256 sealed when it was uploaded;
each written summary's text hash; and each daily anchor's Merkle root, and
whether the case's anchored event still has the anchored hash. So a
third party (a tenant's solicitor, the Ombudsman, a court) can check a pack
without trusting HousingLedger. It can't prove a pack is *complete* beyond
what the ledger and anchors record. Rebuild it after editing its sources
with `node verifier/build.mjs` (a test fails if the shipped copy is stale).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Timeline shows "Email not sent" (`MessageRejected`) | The sender or recipient isn't verified in SES while the account is in the sandbox. See [Email (SES) and the sandbox](#email-ses-and-the-sandbox). |
| `Region "…" is outside the UK` on synth/deploy | Pass `-c allowNonUkRegion=true` (fake data only) or deploy to `eu-west-2`. |
| A viewer gets `403 forbidden` ("Your role is read-only") | Expected: viewers can only read cases and export evidence packs. An admin can change their role on **Staff and roles**. |
| An invited colleague never got the email | Cognito sends it from its own default address (it may land in spam), and the temporary password expires after 7 days. Invite them again: an existing account is added without a second email, so for an expired one an admin resends it from the Cognito console. |
| `budgetAlertEmail context value is required` | Add `-c budgetAlertEmail=you@example.com`. |
| CDK fails at `FrontendConstruct` / asset not found | Run `npm run build --workspace frontend` first so `frontend/dist` exists. |
| `Your session has expired` | `aws login` (or `aws sso login`) again. |
| Sudden `AccessDenied` on things that worked before | Check whether the account's spend limit has paused it (AWS Settings → Billing). |
| Frontend loads but sign-in fails | `frontend/.env` still has placeholders. Redo deploy pass 2. |
| `global is not defined` in the dev server | Already handled in `frontend/vite.config.ts` (`global: 'globalThis'`). Make sure you're on the committed config. |
| AI features always show "not available" | Check the case timeline for `ai_skipped` and its `reason`. `model_error` usually means the Bedrock use-case form hasn't been submitted (see Post-deploy checks). |
| Local: `run.sh` hangs on "waiting for DynamoDB Local" | Docker Desktop isn't running, or ports 8000/9000 are taken. |
