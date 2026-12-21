# DECISIONS.md

Per the PRD's instruction: where the PRD is ambiguous, pick the simplest option and record it here. This file is the single source of truth for every judgment call made during implementation.

---

## D1 — Frontend framework: React + Vite + TypeScript

**Decision:** React 18 with Vite, TypeScript, and a mobile-first component library (Radix UI primitives + plain CSS, no heavy UI framework).

**Why:** The PRD requires mobile-first, WCAG 2.2 AA, usable on a small Android phone over 3G, and asks Claude Code to justify the frontend choice.

- React has the largest ecosystem for accessible component primitives (Radix UI gives unstyled, WAI-ARIA-compliant primitives for dialogs, forms, etc. — critical for WCAG 2.2 AA without reinventing focus-trap/keyboard-nav logic).
- Vite produces small, code-split bundles essential for the 3G/low-end-Android performance requirement, versus a heavier meta-framework (Next.js) that assumes server rendering infrastructure we don't need for an MVP SPA talking to a REST/HTTP API.
- A plain SPA (no SSR) is sufficient: there's no SEO requirement in the PRD, and keeping the frontend static (deployed to S3 + CloudFront) matches the "serverless, cheap, no always-on server" cost guardrail in section 9.
- TypeScript end-to-end (frontend, backend, infra) lets us share the domain types (Case, CaseEvent, Deadline, RuleSet) and the clock/ledger pure functions' type signatures between frontend and backend without duplication or drift.

**Rejected:** Next.js (adds SSR infra we don't need and complicates the "no always-on server" constraint), Vue/Svelte (smaller ecosystem for accessible primitives), plain vanilla JS (too slow to build an accessible wizard-style form flow safely).

---

## D2 — Backend/infra language: TypeScript throughout (Lambda + CDK)

**Decision:** All Lambda handlers in Node.js/TypeScript. CDK in TypeScript (as the PRD prefers).

**Why:** PRD explicitly says "AWS CDK in TypeScript is preferred" and "TypeScript strict mode" is a listed non-functional requirement. One language end-to-end (Lambda, CDK, frontend) minimizes context-switching and lets domain types be shared via a common `backend/src/domain` module imported by CDK (for things like state machine transition tables) and by the frontend build (via a small published type-only package or direct relative import in the monorepo).

**Lambda runtime:** `nodejs22.x` — current GA, no deprecation scheduled. (`nodejs24.x` is also GA and slightly newer; `nodejs22.x` chosen for broader current tooling/CDK-construct support and stability at time of writing. `nodejs26.x` is in public preview — explicitly avoided per AWS's own guidance that preview runtimes are outside the Lambda SLA and must not carry production traffic.)

---

## D3 — Cognito: two separate User Pools, not one

**Decision:** Two Cognito User Pools: `TenantPool` (MFA Optional) and `LandlordPool` (MFA Required, TOTP only). A `Membership` record links a `user_id` (which is always a Cognito sub, from whichever pool the user signed up through) to one or more organisations/properties.

**Why:** Verified against AWS docs: Cognito's `MfaConfiguration` is a **pool-wide** setting (Off / Optional / Required) with **no native per-group scoping**. The only documented way to enforce MFA for specific groups within a single pool is a custom Pre Token Generation Lambda trigger that inspects group membership and conditionally denies/challenges — real but genuinely more complex than the MVP needs.

The PRD's own instruction is "where ambiguous, pick the simplest option." Two pools is simpler: one pool's MFA setting is `REQUIRED` (landlord admin/staff, FR-01), the other is `OPTIONAL` (tenants), enforced by the managed service itself with no custom trigger code to write, test, or maintain. The `persona` choice at sign-up (tenant vs landlord) in Flow A/B naturally routes the user to the correct pool at the Hosted-UI/sign-up-form level.

**Trade-off accepted:** a user cannot literally be "both a tenant and a landlord admin" with one login — this doesn't occur in the PRD's personas (a person signing up as a tenant for one property and later a landlord admin for a different org would need two separate accounts/emails). This is an edge case absent from the MVP's in-scope personas and is noted as a known limitation, not a blocker.

TOTP (authenticator app) is used, not SMS, because: TOTP is available on the Cognito Lite tier (no extra cost), has no per-message send cost, and avoids needing an SNS-based SMS sending setup. Confirmed via AWS docs: TOTP does not require the paid Essentials/Plus tier; email-OTP MFA does.

---

## D4 — AI model: Claude Haiku 4.5 via the `eu.` geographic cross-region inference profile

**Decision:** `eu.anthropic.claude-haiku-4-5-20251001-v1:0` (Amazon Bedrock) for both the photo-quality check and the staff-facing report summary.

**Why:** PRD section 7 requires a vision-capable model, in-region eu-west-2 inference or EU-only cross-region inference, no data sent outside AWS or used for training.

- Verified `eu-west-2` is a valid **source Region** for this model's EU geographic inference profile, and the EU geo profile's destination set is EU Regions only (eu-central-1, eu-north-1, eu-south-1, eu-south-2, eu-west-1, eu-west-2, eu-west-3) — never routes to the US. This satisfies the "EU-only cross-region inference" requirement precisely.
- Haiku 4.5 (vs. the larger Sonnet 5) is the cost-appropriate choice for a bounded, simple per-photo classification task (role, usable, issues, tip) — the PRD caps AI spend with a hard monthly alarm (section 7), and Haiku-class models cost a fraction of Sonnet-class per token for materially the same quality on this narrow, structured task.
- Record for the DPIA (section 10): Bedrock's documented policy is that it does not use customer prompts/completions to train its own or third-party models, and processing stays within the inference profile's declared Region set — satisfying "do not send data to any third party outside AWS" and "confirm where data is processed."

**Follow-up before pilot:** run `aws bedrock get-inference-profile --region eu-west-2` at deploy time to reconfirm the destination Region set, since AWS's own guidance warns not to rely on the profile-ID prefix alone — this is a CI/deploy-time check, not a one-time decision (see `scripts/verify-bedrock-residency.ts`).

---

## D5 — Data model: single DynamoDB table, on-demand billing

**Decision:** One DynamoDB table (`HousingLedgerTable`) using a single-table design with `PK`/`SK` generic keys and GSIs for the access patterns listed in PRD section 8, on-demand (pay-per-request) billing mode.

**Why:** PRD section 9 bans always-on compute and prefers minimal cost at idle; on-demand DynamoDB has zero cost when there's no traffic (pilot scale: 5 orgs, 1,000 tenants — comfortably within the always-free on-demand allowance plus pennies beyond it). A single table (rather than one table per entity) is the standard, AWS-recommended pattern for this access-pattern shape (hierarchical org → property → case → event lookups, PRD section 8's 5 listed patterns) and keeps IAM scoping (least privilege per Lambda) to one table ARN.

Org-isolation (section 10's hard security requirement) is enforced at the **application/query layer**: every handler derives `org_id` from the verified Cognito JWT claims (never the request body) and every query embeds it in the key condition, so cross-org rows are structurally unreachable rather than merely filtered after the fact. This is tested directly per AC-08.

---

## D6 — Ledger hashing: SHA-256 over RFC 8785 (JCS) canonical JSON

**Decision:** Implement RFC 8785 JSON Canonicalization Scheme exactly, confirmed against the RFC's own normative text and official test vector (Section 3.2.2), before layering the hash-chain `hash = SHA256(prev_hash || canonical_json(event_without_hash))` on top.

**Why:** The PRD specifies RFC 8785 explicitly (section 8). Implementing it from the RFC's precise rules (UTF-16 code-unit lexicographic key ordering, ECMA-262 `Number::toString` number serialization including the "Note 2" rounding enhancement, specific control-character escaping) rather than a generic "stable-stringify" library is required because the exact byte sequence being hashed must be reproducible forever — any library that canonicalizes slightly differently (e.g. different number formatting) would silently produce a different hash and break every previously-computed chain. A single vetted implementation, tested against the RFC's own published input/output vector, is the only acceptable approach for a tamper-evidence feature.

---

## D7 — S3 Object Lock mode: Governance in dev, Compliance in prod (per PRD, open until section 14 is resolved)

**Decision:** `GOVERNANCE` mode in the dev CDK stack, `COMPLIANCE` mode gated behind an explicit prod-only flag, left **unset/not deployed to prod** until the retention period is confirmed by a compliance reviewer (PRD section 14's explicit open question).

**Why:** Verified: Compliance mode cannot be shortened or removed by **any** principal, including root, within the retention period — the only escape is deleting the entire AWS account. Deploying Compliance mode with an undecided retention period is irreversible and risks permanently locking test/demo data. Governance mode is tamper-resistant against ordinary users (requires the `s3:BypassGovernanceRetention` IAM permission to override) which is sufficient for dev/demo integrity testing without an irreversible commitment.

---

## D8 — Working-day/bank-holiday data: checked-in fallback, with live refresh

**Decision:** `backend/src/clock/bank-holidays-fallback.json` ships a checked-in snapshot of the `england-and-wales` division from `https://www.gov.uk/bank-holidays.json` (fetched 2026-11-13, covering 2019–2028). A scheduled Lambda refreshes a cached copy in SSM Parameter Store from the live feed; the clock module always prefers the live/cached copy and falls back to the checked-in file only if both the live fetch and the cache are unavailable.

**Why:** PRD section 6 requires exactly this. The checked-in file is the one genuinely external fact the entire deadline-calculation engine depends on, so it is sourced directly from gov.uk's own published feed, not fabricated — the specific dates (e.g. Good Friday 2026-04-03, Christmas Day 2026-12-25, the 2026/2027/2028 substitute days) are reproduced verbatim from the live JSON response.

---

## D9 — Awaab's Law working-day counting convention (PRD's flagged open question, section 6 & 14)

**Decision (provisional, pending legal sign-off per PRD section 14):** Working-day counting starts on the **next working day after** the awareness timestamp's calendar date, and a deadline expressed in N working days falls at **23:59:59 Europe/London time on the Nth working day counted that way**. Hour-based deadlines (the 24-hour emergency clock) count exact calendar hours from the awareness timestamp, with no working-day adjustment.

This matches the PRD's own stated default exactly (section 6) and is implemented as the only convention, with the module structured so a different convention is a one-line change to `clock/rule-engine.ts` — not a redesign — pending the legal reviewer's confirmation the PRD calls for before pilot.

---

## D10 — API shape: single HTTP API (API Gateway v2) + Lambda, no GraphQL

**Decision:** REST-ish HTTP API via Amazon API Gateway (HTTP API, not REST API, for lower cost per PRD's cost guardrails) with per-route Lambda handlers, authenticated via a Cognito JWT authorizer.

**Why:** Simplest option satisfying FR-08 (API rejects illegal state transitions) and the org-isolation testing requirement (AC-08) — JWT claims (`sub`, `custom:org_id` or resolved via a Membership lookup, `cognito:groups` for role) are available directly in the Lambda authorizer context with no extra GraphQL resolver layer to secure separately.
