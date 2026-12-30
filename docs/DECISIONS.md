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

---

## D11 — Awaab's Law Phase 2 rule set and hazard categories (HL-001)

**Decision:** Add the Phase 2 rule set `awaab-phase2-2026-11-30` (`backend/src/clock/rule-sets/awaab-phase-2.ts`), separate *what the hazard is* (`HazardCategory`) from *how urgent it is* (the tenant's `reported_as_emergency` flag and the staff classification), and pick the rule set from the awareness time (`clock/select-rule-set.ts`).

**Owner-approved 2026-12-24, still needs legal confirmation before any real customer relies on it:**
- Old-to-new hazard mapping: `gas_smell`→`fire_explosion`, `electrical_danger`→`electrical`, `no_heating_hot_water`→`excess_cold`, `water_leak`→`damp_mould`, `structural_danger`→`structural_collapse`, `other_emergency`→`other_hhsrs` (`damp_mould` is unchanged). Old cases keep their `hazard_type` and their Phase 1 rules; the mapping is only used to give them a category for display. There is no data migration and no table change.
- The 12-week SPW backstop (`spw_begin_backstop_12w`) is counted as 84 calendar days after the day the investigation concluded (day 0), due 23:59:59 Europe/London. **Needs legal confirmation**, as does whether "begin" can be met by recording `spw_steps_taken`. The rule is flagged `needsLegalConfirmation` and the UI says "awaiting legal check".

**Choices made while building (not owner-reviewed):**
- *Rule-set boundary:* Phase 2 applies when awareness is at or after 2026-11-30 00:00 Europe/London ([G1] section 12). Every recompute uses the version stored in the `submitted` event; cases without one (all pre-HL-001 cases) use Phase 1.
- *Source sections:* taken from the [G1] guidance headings: emergency 6, standard investigation 5.1.1, written summary 7, safety work 8, SPW begin and backstop 8.2, SPW completion 8.3. The regulations' own text was not read.
- *Significant investigate clock:* starts on report for the 8 significant categories (conservative, as in Phase 1), and stops if the case is classified `not_significant` or `emergency` (the emergency has its own 24-hour clock). `other_hhsrs` is emergency-only: classified `significant`, it gets no statutory clocks.
- *SPW begin (5 working days):* met by either `spw_begun` or `spw_steps_taken`, whichever comes first. Applies to significant and emergency cases.
- *SPW completion:* a product target of 20 working days from `spw_begun`, met by `spw_completed` (or the legacy `further_works_done`). It replaces `further_works_reasonable_time_provisional` in Phase 2 only. Phase 1 is unchanged.
- *State machine:* `spw_begun` and `spw_steps_taken` are informational (allowed in any state), because the begin duty runs alongside make-safe. `spw_completed` moves `made_safe`→`resolved`, like `further_works_done`.
- *Summary exemption (minimum for HL-005):* `made_safe` with `summary_exempt: true` is allowed straight from `investigated`, and removes the written-summary duty. Nothing checks the exemption yet, and the UI doesn't offer it. **TODO(HL-005):** validate it (works complete within 3 working days, tenant told) and add the UI.
- *Wizard options:* 12 plain-English options, each mapped to a category plus an emergency flag (`ReportWizardPage.tsx`). New options are "Fire safety problem", "Home is too cold", "Home is too hot", "Risk of a fall" and "Pests, rubbish or drains". The flag is the tenant's view only; staff still classify.
- *"Phase 2 rules" label:* shown to staff only, in the case's deadline list. Showing it to tenants is still the owner's decision (HL-001 risks).
- *API:* `POST /cases` takes `hazardCategory` + `reportedAsEmergency`, and still accepts the old `hazardType`, which it maps. `GET /cases/{id}` now also returns `deadlines[]` from the cached deadline rows.

**Why:** Without Phase 2, a significant excess-cold case reported today gets no clock at all. Keeping rule sets as versioned data and selecting them by awareness time means old cases keep the rules they were opened under.


---

## D12: New-report and deadline emails (HL-016)

**Decision:** On `submitted`, email the org's `repairs_email` (linked cases only) and send the tenant a receipt. Deadline warnings and breaches also go to the repairs inbox, as well as to each active staff member. Every send is wrapped by `services/report-notifications.ts`, which never throws.

**Choices made while building (not owner-reviewed):**
- *Ledger payload:* `email_delivered` / `email_failed` record `kind`, `recipient` (a role: `repairs_inbox`, `tenant`, `staff`) and `ses_message_id` or `error`. **Email addresses are not written to the ledger**, because it is append-only and personal data in it could never be corrected or erased.
- *What gets a ledger event:* the repairs-inbox email and the tenant receipt on a new report, and the repairs-inbox copy of each deadline warning or breach. Copies to individual staff are only logged, so a big team doesn't fill the timeline.
- *Not blocking:* sends run after the report and its deadlines are saved. Each send is capped at 4 seconds with one SES retry, so the worst case adds about 4 seconds to `POST /cases` (its Lambda timeout went from 10 to 20 seconds). The report is never failed by email.
- *Emergency wording:* the subject starts `EMERGENCY:` when the tenant reported it as an emergency. The body says "reported as an emergency by the tenant", because only staff classify.
- *Case link:* `SITE_URL` (the CloudFront URL) is passed to the submit Lambda so the email links to `/cases/{id}`.
- *Sender:* `sesFromAddress`, which defaults to the budget alert email. The stack creates an SES `EmailIdentity` for it; the owner clicks the verification link. While in the SES sandbox, recipients must be verified too (README "Email (SES) and the sandbox").

---

## D13: Correcting a classification (HL-015)

**Decision:** Staff correct a mistaken classification with a new `reclassified` event `{ from, to, reason }`. The original `classified` event is never edited or deleted. Both stay in the hash chain, and the timeline shows "Reclassified from X to Y" with the reason, to staff and tenant.

**NEEDS LEGAL CONFIRMATION before any real customer relies on it:**
- *Clocks restart from the ORIGINAL awareness time*, not from the correction. Reclassifying `not_significant` → `significant` brings back the 10-working-day investigation clock counted from the original report; reclassifying to `emergency` brings back the 24-hour clock from the original report, so a late correction can land past it, and that duty shows as missed. We chose this so a mistake can't buy the landlord extra time. The legal review must confirm that this is what the law expects after a reassessment on new information (the Ombudsman expects reassessment; whether the statutory clock restarts from the new information is the open question).

**Choices made while building (not owner-reviewed):**
- *When it's allowed:* from `triaged` and `normal_repair` only, so once an investigation is logged it is HL-004's renewed investigation instead. Staff and admin only; tenants get 400.
- *Validation:* `reason` is required, at least 10 characters once trimmed (400 otherwise). `from` is taken from the ledger, never from the client. A no-op (same classification) or a case not yet classified gets 400.
- *Classification in force:* the latest `classified` or `reclassified` event. The rule engine uses it, and the case record's cached `classification` now follows it (before HL-015 that field was declared but never written).
- *Overdue flag:* the `reclassified` event records `overdue_duties`, the statutory rule IDs already missed once the correction is applied, so the flag is part of the permanent record. The deadline list shows those duties as missed too. Product targets are never listed.
- *Several corrections:* allowed, each with its own reason, while the case is still before investigation.

---

## D14: Staff-logged reports from any channel (HL-002)

**Decision:** Staff log a report with `POST /orgs/{orgId}/cases`. The case has `mode: 'staff_logged'` and opens with a new `case_opened` ledger event `{ channel, reportedBy: { role }, awarenessAt, enteredAt, awarenessReason?, logged_late, rule_set_version, hazard_category, reported_as_emergency, description, household flags }`. Every awareness clock counts from `awarenessAt`; `enteredAt` (the server time) is the event's `at`. Both show on the timeline.

**Owner to confirm (HL-002 risks):** staff can enter a past awareness time. The visible `enteredAt`, the `logged_late` flag and the required reason are the safeguards.

**NOT built, needs an owner decision (tenant personal data):**
- *`tenantContact`* (in the spec as optional) is **rejected with 400**. Storing it means deciding where (not the append-only ledger, which can't be corrected or erased: D12), for how long, and under which DPIA entry. No receipt email is sent for staff-logged cases: there is no tenant account, and an address is never guessed.
- *`reportedBy.name`* is **rejected with 400** for the same reason. Only the role is recorded.
- *Household health flags entered by staff* (`higher_health_risk` and the rest) are stored in the ledger, as they already are for tenant reports. They are special-category data, so the DPIA must cover them (HL-002 risks).

**Choices made while building (not owner-reviewed):**
- *"More than 1 working day before now":* late means the entry is after 23:59:59 Europe/London on the first working day after the awareness date. This is the same counting as the clocks (D9), with bank holidays.
- *Future times:* rejected with 400, with 2 minutes allowed for clock skew. A reason does not override this.
- *Before the property was added:* allowed only with a reason (the spec says "unless `awarenessReason` is given").
- *Cross-org:* a property not in the caller's org, or a caller who isn't admin/staff of the org in the path, gets 404, with a `staff_open_case_denied` log line (as AC-08).
- *Rule set:* chosen from `awarenessAt` (D11), so a report of awareness before 30 Nov 2026 gets Phase 1 even if logged later.
- *Link a tenant:* reuses invite creation with an optional `caseId` (same property, staff-logged cases only). The case gets `invite_created` (invite id only, never the code); redemption writes the tenant's case pointer and a `tenant_linked` event. The tenant then sees the whole timeline, including the staff-entered description, but not staff-only details (reporter role, late reason), which the timeline shows to staff only.
- *Attachments:* staff and admins may also upload PDF (letters of claim, saved emails). Tenants are still limited to JPEG, PNG and HEIC. PDFs never go to the AI.
- *Queue:* `GET /cases?orgId=..&channel=..` filters by channel; tenant-app cases have no channel and match `app`. The table shows the channel and the awareness date.
- *Day Zero:* a `letter_of_claim` case's opening milestone reads "Day Zero: letter of claim received" ([G1] section 13.3).
- *No AI* runs on staff-logged reports (out of scope).

---

## D15: Written summary v2: government template, required contents, "given" record (HL-005)

Sources: MHCLG, "Awaab's Law Phase 2: guidance for social landlords" [G1] (updated 30 Nov 2026), sections 7, 7.1, 7.2, 7.3 and 7.5: https://www.gov.uk/government/publications/awaabs-law-phase-2-guidance-for-social-housing-landlords/awaabs-law-phase-2-guidance-for-social-landlords#issuing-a-written-summary-to-tenants. **The Regulations' own text (Part 4, regulations 9 and 10) was not read.**

**Decision:** Staff fill the template's contents as structured fields; the server renders the letter from `notifications/written-summary-template.ts` (version `mhclg-template-2026-11-30.v1`), checks it, hashes it and records it in `summary_sent`. Each investigation needs its own summary or a `works_completed_notice`.

**From the guidance (not our choice):**
- *Required contents* ([G1] 7.1): whether a significant or emergency hazard was found and what it is; for each action, what it is and a target timeframe to begin and complete it; or, if no action is needed, that none is needed and why; how to contact the landlord. `summary_sent` is refused (400, no ledger write) without these or with any `[PLACEHOLDER]` left.
- *Template* ([G1] 7.2): there is no separate template file. The template is printed inside the guidance, and "its use is not mandatory". The 9 headings are used in its order. Sections with no content are left out and the rest renumbered, as the guidance's own worked example does.
- *"Given"* ([G1] 7.3): "The timeframe of 3 working days is for the summary to be given by the landlord not received by the tenant." The five methods are in person, by post, by email, by text message, and left at their home. Keeping a record of when it was given is "encouraged", not required.
- *One per investigation* ([G1] 7): "Where multiple investigations are required for one issue, a social landlord must usually issue a written summary after each investigation."
- *Exemption* ([G1] 7): no summary if "all required works (both to make the home safe and prevent the problem recurring) are completed ... before the end of the 3 working day period", but landlords "must still inform the tenant that the work has been completed". Day 1 is the day after the investigation concludes.

**NEEDS LEGAL REVIEW before any customer relies on it:**
- *The fixed wording* of the rendered letter (preamble, the "Awaab's Law means that we must" list, section 1 sentences, the complaints section and sign-off). It is adapted from the government template; the owner or a lawyer must review it (ROADMAP HL-005 risks).
- *What counts as "given"* for each method (e.g. whether posting on day 3 is "given" on day 3, or deemed later). We record the staff-entered `givenAt` as the moment given, for every method. The guidance doesn't settle this, and the Regulations were not read.
- *The exemption test:* we accept `works_completed_notice` only if `made_safe` and `spw_completed` (or the legacy `further_works_done`) were both **logged** after the investigation and by 23:59:59 Europe/London on the 3rd working day. Whether "required works" can be met some other way (e.g. no preventative work needed at all) needs legal confirmation. For now a case that needs no preventative work must still record `spw_completed`, or give a summary.
- *Complaints signposting:* the template's section 9 is marked optional and points to Make Things Right and section 11 of the tenant guidance. We always include it, and also name the Housing Ombudsman Service, because [G1] 7.5 says landlords should say "how to contact the Housing Ombudsman Service".

**Choices made while building (not owner-reviewed):**
- *Rule set revision:* rather than edit the published `awaab-phase2-2026-11-30`, new Phase 2 cases get `awaab-phase2-2026-11-30-r2`. Its only change is the written-summary rule: one deadline per investigation (the first keeps the id `written_summary_3wd`, later ones are `written_summary_3wd__<seq>`), a new status `not_required` set by `works_completed_notice`, and the unvalidated `summary_exempt` waiver removed. Cases opened before this change keep the old rule set, including its `summary_exempt` waiver, so their deadlines don't move.
- *`givenAt`* counts for the clock for every rule set (old cases too), because "given" is what the law measures. It may be earlier than entry; more than 1 working day earlier needs `givenAtReason` (same test as HL-002). It cannot be in the future or before the investigation.
- *`givenBy`* is the signed-in staff user's id. No name is stored.
- *Contact details:* `landlordContact` is free text. Letters containing an email address are refused, because the letter is stored in the append-only ledger (D12). Give a phone number or postal address. The contact is remembered in the staff member's browser only.
- *`contentHash`* is the SHA-256 of the exact UTF-8 letter text, which is stored in the event (`summary`) and shown to the tenant verbatim. `/verify` re-hashes it; a mismatch makes `overallValid` false.
- *Sending:* recording a summary does not send it. The roadmap says "Email sending stays as today", and today nothing emails the summary; adding a send would need the tenant's address (a staff-logged case may have none). Staff give it by the chosen method and record it. **Owner to decide** whether `method: email` should also send it through SES for tenants with an app account.
- *AI draft (prompt `written-summary-v2`):* fills only sections 2 to 7, from the notes of the investigation being summarised. It never writes the finding (section 1 is staff's `findings`), refuses any date not in the staff notes, keeps the severity-word guardrail, and still records `modelId`, `promptVersion` and `inputHash`. HL-003/HL-004 fields aren't built yet, so the draft uses the investigation findings only.
- *State machine:* `summary_sent` is also allowed from `made_safe` and `resolved` (state unchanged), so a summary can follow a quick make-safe. Recording made safe from `investigated` is offered as "summary still to follow".
- *Second investigation:* the per-investigation logic is built and tested on event logs, but there is no way yet to log a second investigation (`investigation_logged` is only allowed from `triaged`). That arrives with HL-004 (renewed and further investigations, still `proposed`).
- *Not built:* translation, SMS/post sending, easy-read versions (out of scope), and org branding beyond the org name.

---

## D16: Staff accounts, roles and case ownership (HL-007)

**Decision:** Three landlord roles on the existing membership record: `admin`, `staff`, `viewer` (read-only: cases, timelines, verify and evidence packs). Admins invite staff with `POST /orgs/{orgId}/staff-invites`; cases get an owner through a `case_owner_assigned` ledger event.

**Owner decisions applied:**
- *No email-OTP MFA.* The landlord pool stays TOTP-only (authenticator app), MFA required. Email OTP needs Cognito's paid Essentials tier (D3), so it would add a running cost. The user pool is not changed by HL-007.
- *Migration of existing users:* no data migration is run. A membership with no recognised role is read as `staff` (`normaliseRole` in `auth/roles.ts`); org creators already have `admin` from `createOrganisation`. So every existing landlord user keeps working with the same access as before.
- *Invites by Cognito's own email:* `AdminCreateUser` with `DesiredDeliveryMediums: ['EMAIL']`, so there is no SES sandbox step and no new cost. The email is used only for that call; the table holds the Cognito sub, the role and `invited_by` (D12).

**Choices made while building (not owner-reviewed):**
- *Role checks in one place:* `auth/roles.ts`. `requireMembership` raises `ReadOnlyRoleError` for a viewer and handlers return 403 (`readOnly()`); other wrong-role or non-member answers keep their old codes (404 for case lookups, as AC-08). Upload, confirm and AI-check routes call `requireCaseWrite` before any write.
- *What a viewer can do:* list cases, open a case, read the timeline, run verify and export the evidence pack (the export's audit event records `actor_role: landlord_viewer`). Everything else is 403, including comments, AI summaries and invites. Viewers can't be case owners and don't get deadline emails.
- *Who assigns:* admin or staff, to any active admin or staff member of the same org (including themselves). Assigning the current owner again is 409; a closed case can't get a new owner.
- *Ledger payload:* `{ assignee_user_id, previous_assignee_user_id?, missed_duties, after_missed_deadline }`. `missed_duties` are the statutory rule IDs already breached at that moment (product targets excluded, as D13). The timeline shows "Case owner changed after a missed deadline" in the breached style.
- *Tenants* see "A member of staff took charge of your case", with no names or ids. Owner fields are not returned to tenants.
- *"Unassigned older than 1 working day":* open, no owner, and now is past 23:59:59 London on the first working day after the awareness date (same counting as D9 and HL-002's "logged late"). It is computed on read with the checked-in holiday list, so reads make no network call.
- *Existing account:* inviting an email that already has a landlord account (for example staff at another org) adds the membership without sending a second email. Inviting a current member is 409; inviting yourself is 400.
- *Roles:* only admins change roles (`POST /orgs/{orgId}/staff/{userId}/role`, read-then-Put on both membership rows with a condition on `updated_at`). The last active admin can't be demoted.
- *Display names:* the staff list looks emails up from the landlord pool (`ListUsers`, by sub) for display only. They are never written.
- *Landing page:* `GET /me/orgs` lets an invited member's browser find their org (before, the org id came from the creating browser's local storage).
- *Not built:* removing a member (revoked status is already modelled but there's no route yet), SSO, teams, contractor logins (out of scope).

---

## D17: Daily hash anchoring (HL-009)

**Decision:** A scheduled Lambda (`backend/src/handlers/daily-anchor-sweep.ts`, 07:00 UTC daily, same `pilotOrgIds`-parameterised pattern as the auto-close sweep — `infra/lib/scheduling-construct.ts`) reads every case's current ledger chain-tail hash for each pilot org, builds one SHA-256 Merkle root over them (`backend/src/anchoring/merkle.ts`), and writes one `AnchorDocument` (`backend/src/anchoring/anchor.ts`) to a **new, separate** S3 bucket (`housingledger-anchors-<stage>-<account>`, Object Lock), never the existing upload bucket and never the DynamoDB table. The sweep only reads ledger hashes; it never writes a ledger event — `appendCaseEvent()` remains the only writer of ledger events.

**Why a separate bucket, not the upload bucket or the table:** the whole point (roadmap: "The README says that an account admin could rewrite a whole chain... Without an anchor, 'tamper-evident' is weaker than the marketing implies") is a commitment that lives somewhere OTHER than the data store an over-privileged admin could rewrite. Reusing the upload bucket would still satisfy that, but a dedicated bucket keeps the anchor's own access policy and retention independent of attachment storage's (different lifecycle rules, different audience for who should ever read it).

**Anchor shape (the stable contract HL-008's offline verifier is meant to reuse — see `anchoring/anchor.ts`'s top comment for the full recipe):** one JSON object per org per UK calendar day, at `s3://<anchorBucketName>/anchors/<orgId>/<anchorDate>.json`: `{ schemaVersion, orgId, anchorDate, generatedAt, algorithm, leafCount, cases: [{ caseId, tailSeq, tailHash }, ...] (sorted by caseId), merkleRoot, rfc3161: null }`. A verifier recomputes the Merkle root from `cases` to check the anchor's own self-consistency, then checks a case by recomputing its own chain and confirming the event at the anchored `tailSeq` still has the anchored `tailHash`.

**Owner decisions still needed:**
- *Retention period:* `GOVERNANCE` mode with a **1-year placeholder** retention is used in dev, matching D7's existing split for the upload bucket (`COMPLIANCE` only for prod, only once a real period is confirmed — it can never be shortened once set, even by root). The real retention period for an anchor (which, unlike an upload, is tiny and cheap to keep far longer) is an open question the owner must confirm before any anchor is relied on for real data — tenant disputes and Ombudsman cases can run for years after a case closes.
- *External timestamping authority (RFC 3161):* deliberately **not built** this run (owner hasn't picked a vendor). `AnchorDocument.rfc3161` is reserved and set to `null` for every anchor so adding a real TSA token later is a one-line fill-in, not a shape change.
- *Case scope:* only cases held under an org's partition (`ORG#<orgId>`, i.e. linked and staff-logged cases) are anchored. Unlinked tenant cases (`USER#<id>`, no org) are out of scope for the per-org anchor, since there's no org to anchor them under; not flagged as a roadmap gap because unlinked mode has no org-level concept at all today.
- *Schedule offset:* chosen to run at 07:00 UTC, one hour after the existing 06:00 auto-close sweep, so a same-night auto-closure is reflected in that day's anchor. Not owner-reviewed; easy to change if a different time is wanted.


## D18: Evidence pack v2 and the offline verifier (HL-008)

**Decision:** `GET /cases/{caseId}/evidence-pack` builds a ZIP (`backend/src/evidence-pack/build-pack.ts`) with `manifest.json`, `ledger.json`, `duties.json`, `timeline.pdf`, `attachments/<seq>-<attachmentId>.<ext>`, `anchors/<YYYY-MM-DD>.json`, `README.txt` and `verify.html`. The ZIP goes to the upload bucket under `evidence-packs/<caseId>/` and the API returns a 5-minute presigned download link. The export writes `evidence_pack_exported` through `appendCaseEvent()` with `packSha256` (SHA-256 of the whole ZIP) and `manifestSha256`.

**Choices made (not owner-reviewed, easy to change):**
- *Download by link, not in the response body.* A pack with 10 photos of up to 10 MB is far over API Gateway's 6 MB response limit. Pack copies expire after 7 days (lifecycle rule on `evidence-packs/`); they can always be rebuilt from the ledger and the original files. The bucket's Object Lock still applies to them (dev: 30-day GOVERNANCE).
- *Libraries:* `pdf-lib` 1.17.1 (MIT; its deps `@pdf-lib/standard-fonts` MIT, `@pdf-lib/upng` MIT, `pako` MIT and Zlib, `tslib` 0BSD) for the PDF, `fflate` 0.8.4 (MIT) for the ZIP. Both pure JS, no headless browser. The verifier uses no library: WebCrypto for SHA-256, an inlined RFC 8785 JCS, and the browser's `DecompressionStream` to read the ZIP.
- *PDF contents:* page 1 is the case summary and the duty table; then every ledger event (time, type, actor role, a short payload summary, seal); then the files and anchors with their SHA-256. Photos are **not** embedded in the PDF: they are in the ZIP as the original bytes so their hashes can be checked. The PDF uses the standard Helvetica font, which only covers the WinAnsi character set; other characters show as `?`, and the exact text stays in `ledger.json`.
- *Duty table:* rows come straight from `computeDeadlines` (statutory only; product targets left out). `computeDeadlines` now also returns `completed_at` (the earliest completing event's effective time), additive only, so "done at" isn't a second calculation. Outcomes: met, missed (late or overdue), not required, not yet due. **"Missed with endeavours evidence" is never produced**: it needs HL-004's reasonable-endeavours log, which isn't built, so missed duties show as missed and the pack and PDF say so. No endeavours rule was invented.
- *Which anchors go in the pack* (`backend/src/evidence-pack/anchors.ts`): only anchors dated on or after the case opened; of those, for each ledger event the first anchor on or after its UK date and the one after (the sweep runs at 07:00 UTC, so an event logged later that day is first anchored the next day), plus the latest 3, capped at 40 (keeping the latest). Unlinked tenant cases have no org and no anchors (D17), and the pack says so.
- *Verifier checks* (`verifier/verifier-core.mjs`, one file, no imports, no network): every manifest file's SHA-256; the hash chain (names the first broken event); each photo/document against the SHA-256 sealed in its `attachment_added` event; each written summary's `contentHash`; each anchor's Merkle root recomputed from its own `cases`, and the case's anchored `tailSeq` still hashing to `tailHash` (this catches a whole-chain rewrite). A pack with no anchors passes with a note. `verify.html` has a CSP of `default-src 'none'`, so the page can't load or send anything. `node verifier/build.mjs` rebuilds `verifier/verify.html` and the copy bundled into the Lambda; a test fails if either is stale.
- *Lambda sizing:* the export route goes from 256 MB / 10 s to **1024 MB / 28 s** (28 s stays under API Gateway's 30 s cap). Measured locally: 10 x 10 MB photos build in about 0.3 s and add about 100 MB of memory; 10 x 2 MB in about 0.1 s. S3 reads and writes add to that in AWS. The bundle grows from about 0.8 MB to 1.6 MB minified (pdf-lib about 470 KB, pako 47 KB, fflate 10 KB, verifier page 27 KB).
- *IAM added to the export Lambda only:* `s3:PutObject` (and CDK's `PutObjectLegalHold`/`PutObjectRetention`/`PutObjectTagging`/`PutObjectVersionTagging`/`Abort`) on `uploads/evidence-packs/*`; `s3:GetObject` on `anchors/*` in the anchor bucket; `s3:ListBucket` on the anchor bucket with `s3:prefix` limited to `anchors/*`. Nothing writes to the anchor bucket.

**Owner decision still needed:**
- *Publish the verifier's source publicly?* The roadmap recommends it ("trust needs it"): a solicitor or the Ombudsman can then read and run the exact code without trusting HousingLedger. Not done: no public repo, website or package has been created. The files carry `LICENCE: TODO`; choose a licence (e.g. MIT or Apache-2.0) and where to publish. Until then each pack still carries the readable source inside `verify.html`.
- *Pack copy retention:* 7 days is a placeholder.

---

## D19: Link complaints to cases and prompt a reassessment (HL-011)

**Decision:** A new `complaint_linked` ledger event, `{ stage: 1 | 2 | 'ombudsman', reference, receivedAt }` (`backend/src/domain/complaint.ts`), added to the staff-allowed and informational event sets (`handlers/add-case-event.ts`, `state-machine/case-state-machine.ts`): it never moves the case state and starts no clock, matching the roadmap's "not in scope" line. Only the complaint reference and stage are ever written — never a complainant's name, email or any other identifying detail (same principle as D12).

**Scope decision on "a short HL-003 triage" (not owner-reviewed, easy to change):** HL-003 (structured triage) is not approved and not built, and the roadmap's "not in scope" line rules out a complaints module or complaint timescale clocks. Rather than guess at a new structured reassessment form that would effectively be a small HL-003, the reassessment prompt reuses what already exists:
- If the case is still in `triaged` or `normal_repair` (before an investigation is logged), the UI points staff at the existing "Change classification" control (HL-015's `reclassified` event) — the one place the app already lets staff redo the triage call, with a required reason.
- Otherwise (investigation already logged, so reclassification is no longer a legal transition), staff log a free-text reassessment as a plain `comment_added` note, prefixed with which complaint prompted it (e.g. "Reassessment following stage 1 complaint CMP-100: ..."). This is the existing comment mechanism, not a new event type or payload shape — it carries no new ledger vocabulary and needs no state-machine change.

Both paths are driven from a new frontend component, `frontend/src/components/ComplaintLinkForm.tsx`, shown on the staff case page next to "Change classification". It does not gate linking the complaint on which path is available; it just shows the prompt that applies once the complaint is linked.

**Evidence pack:** no change to `backend/src/evidence-pack/` or `verifier/`. HL-008's pack builder already writes every ledger event verbatim into `ledger.json` and lists every payload field in the PDF timeline, so `complaint_linked` events — including their reference and stage — appear in the pack with zero code change there. Confirmed by a test in `backend/test/complaint-link.test.ts` that builds a pack from a case with a linked complaint and checks the reference appears, and that the pack's file list is unchanged from HL-008's documented layout.

**Not built, and not needed for the roadmap's "done when":**
- A complaints module, list of open complaints, or any complaint-side workflow (the roadmap explicitly excludes this).
- A complaint timescale clock (excluded).
- Any new frontend page: this is a form on the existing case page, not a new route.

---

## D20: The daily sweeps find every org themselves (bug fix)

**Problem:** the auto-close sweep (06:00 UTC) and the daily anchor sweep (07:00 UTC) only processed the org ids in their EventBridge input, which came from the `pilotOrgIds` CDK context. That list was empty for weeks, so both jobs silently did nothing, and any org created later was never covered unless someone edited the list and redeployed.

**Decision:** org META records get a sparse entry on the existing GSI2: `GSI2PK = 'ORGLIST'`, `GSI2SK = 'ORG#<orgId>'` (`db/keys.ts`), written by `createOrganisation`. `listAllOrgIds()` (`db/org-store.ts`) reads it with a paginated Query, never a Scan. Each sweep processes the **union** of that list and any `orgIds` still in its event, de-duplicated (`orgIdsForSweep`). If listing fails, the sweep logs it and still processes the event's ids. The EventBridge input is unchanged, so the current test org stays covered even before its record is backfilled.

- *No collision with the invite lookup:* GSI2's other use is `GSI2PK = 'INVITEHASH#<sha256>'`, `GSI2SK = 'INVITE'`. `ORGLIST` has a different prefix and no `#`, so the two partitions can never meet, and only org META records carry `ORGLIST`.
- *No new GSI or table:* GSI2 already projects ALL, so no index change; the sweeps' roles already allow `dynamodb:Query` on `index/*`, so no IAM change. Update/Delete stay denied.
- *Scale:* one partition holds every org. That's fine to many thousands of orgs; revisit only if that ever matters.
- *Existing orgs:* `scripts/backfill-org-index.ts` adds the entry (dry run first; steps in AGENTS.md, section 3 "Daily hash anchoring"). Until it's run, an old org is only swept if it's still in `pilotOrgIds`.

## D21: Technical codes are hidden from users

**Decision:** the app no longer shows hashes, seals, entry numbers, chain heads, model IDs, prompt versions or raw event names to tenants or staff. The tamper-proofing (hash chain, daily anchors) still runs and is still stored; the API is unchanged. The record check shows one calm line when all is well. When it fails, tenants get a plain message and staff also get a collapsed "Technical details" (entry number and reason) in the check panel. Staff can still find the full technical proof in the evidence pack ZIP (its offline checker and ledger files) and in the audit fields stored on each case event. Product-target deadlines are labelled "Our own target (not set by law)". Every event type has plain timeline wording (`EVENT_COPY` in `frontend/src/components/Timeline.tsx`, checked by `backend/test/timeline-wording.test.ts`); unknown ones show "The case was updated".

---

## D21: The evidence pack reads like a case file; the proof moves out of sight (HL-008 simplification)

**Decision:** The owner (a non-technical founder) decided the pack must be useful to housing officers, tenants and Ombudsman caseworkers, not a technical showpiece. The tamper-proofing stays; it moves into a folder. New ZIP layout: `READ-ME-FIRST.txt` (five plain lines), `timeline.pdf`, `photos-and-documents/` (e.g. `2027-01-12 photo 1.jpg`), and `technical-proof/` (`README.txt`, `verify.html`, `manifest.json`, `ledger.json`, `duties.json`, `anchors/`). Supersedes the layout and PDF contents in D18; the hashing, ledger, anchors and API response shape are unchanged.

**What changed:**
- `timeline.pdf` is now a case history with no hashes, seals, entry numbers or event codes: summary box (reference, address when the case has a property, hazard, when the landlord became aware, status), "What the law requires and where this stands" (Met / Missed / Still open / Not required), a dated "What happened" story of one plain sentence per event, letters given to the tenant in full, the photo and document list, and "About this record". UK dates, 24-hour times, Europe/London. Wording lives in `backend/src/evidence-pack/case-history.ts`, copied from the idea of `Timeline.tsx` (the backend does not import the frontend). Routine events with nothing for a reader (emails, AI checks, deadline warnings, pack exports) are left out of the story; they remain in `ledger.json`.
- Photos are renamed `<UK date added> photo|document <n>.<ext>`. `manifest.json` keeps each file's internal `attachmentId`, so the checker still matches files to the hashes sealed in the record.
- The checker's page leads with "Nothing has been changed" or "Something has been changed or is missing: <what>"; codes sit under "Details for experts". It resolves manifest paths from the ZIP root, under a folder added by unzipping, or as loose files.
- The PDF no longer lists anchors or hashes; the anchor note is still in the manifest.

**Choices made (not owner-reviewed):**
- The address comes from the case's property record (linked and staff-logged cases); unlinked cases have none, so the line is omitted.
- Pack format string stays `housingledger-evidence-pack-v2`; the checker still accepts older flat-layout packs because paths are resolved flexibly.
- The PDF says a missed duty is not a judgement on reasonable endeavours (HL-004 is still not built).

**Owner decision still needed:** whether a case's status line should use different wording for tenants and staff (today it is one neutral wording).

## D22: Sign in with Google, for tenants and landlord staff

**What.** Both pools offer "Continue with Google" next to email and password.
Cognito is the OAuth server the app talks to (Authorization Code with PKCE,
public client, `identity_provider=Google` so Cognito goes straight to Google).
Cognito is a confidential client of Google; the Google client ID and secret
live in Secrets Manager (`housingledger/dev/google-oauth`) and CloudFormation
resolves them at deploy time, so they are never in the repo or the template.
Our API keeps seeing only Cognito access tokens, so the authorizers, roles
and memberships are unchanged.

**Sign-in domains.** Cognito's own domains, `housingledger-tenant-<stage>` and
`housingledger-staff-<stage>` (`*.auth.<region>.amazoncognito.com`). Google's
allowed redirect URIs are `https://<domain>/oauth2/idpresponse`. A move to
eu-west-2 or a custom domain means adding the new addresses in Google.

**One account per person.** A pre sign-up trigger (`handlers/pre-signup-link.ts`)
links a first Google sign-in to an existing account with the same verified
email, so the person keeps their user id (which every membership and case
uses). It never links to an unconfirmed account, so nobody can pre-register
someone else's address. A password sign-up for an address that already uses
Google is refused with a plain message. Staff invites still go through
AdminCreateUser; an invited colleague can then use Google with the invited
address instead of the temporary password.

**Access is still by invitation.** Google proves who someone is, not what they
may see. A tenant still needs an invite code (or unlinked mode); staff still
need an admin's invite.

**Trade-off: staff MFA.** The landlord pool requires an authenticator app for
password sign-in. A Google sign-in is trusted as it is: Cognito does not ask
for a second factor, and we cannot see whether the Google account has 2-step
verification. Acceptable for the pilot. For real customers, staff should use
their organisation's Microsoft sign-in (where their IT enforces MFA), added as
another OIDC provider the same way.

**Data.** Only `openid email` is requested: no name or photo.

**Sign-out.** A Google session also ends on the Cognito domain (`/logout`), so a
shared computer does not sign the next person straight back in.

## D23: The app moves to London (eu-west-2) (HL-006)

**What.** `HousingLedger-dev` now runs in eu-west-2, deployed without the
`allowNonUkRegion` override, so the UK guard in `infra/bin/app.ts` passes on
its own. London started empty (owner's choice): no data was copied from
Sydney, which only ever held fake data. The Sydney stack is removed once the
owner has checked London.

**Names that had to change.** Bucket names and CloudFront access-control
names are global, so the London ones carry the region
(`housingledger-uploads-dev-<account>-eu-west-2`). Sign-in domains are
`housingledger-tenant-dev-uk` and `housingledger-staff-dev-uk`. Sydney keeps its
old names so it isn't replaced while it winds down. Once Sydney is gone these
special cases can be removed.

**AI.** Bedrock uses the `eu.` Haiku 4.5 inference profile, which routes only
between EU regions (including eu-west-2). There is no UK-only profile. UK GDPR
treats the EU as adequate, but the DPIA should say that AI requests may be
processed in an EU region.

**Budgets after advanced features.** Activating advanced features removed the
account's hard spend limit. The existing budgets count spend after credits,
which stays at $0 while promotional credit lasts and so would never warn. A
new account-wide budget, `housingledger-usage-before-credits` (owned by the
London stack), counts usage before credits and emails at $10 and $25 actual,
and at $25 forecast, each month. The Bedrock token alarm is unchanged.

## D24: Everyday words on screens, in emails and in the case history PDF

**What.** Owner feedback: too much reads like a legal document. Screens, emails
and the evidence pack PDF now use everyday words. For example: "time limit"
not "legal deadline"; "check the problem" not "investigate"; "how serious is
it" (Emergency / Serious / Not serious) not "classify the hazard"; "letter to
the tenant" not "written summary"; "work to stop it coming back" not
"supplementary preventative work"; "first heard about it" not "became aware";
"Late" not "Overdue"; "case history" not "evidence pack". Countdowns say
"3 days left" instead of "3d 4h".

**Single source.** `backend/src/domain/plain-steps.ts` gives each time limit
(by `rule_id`) a plain name for staff and tenants and a plain "time allowed".
Screens, emails and the PDF all use it, so a step has one name everywhere. A
test fails if any rule lacks plain wording or uses legal jargon, and another
checks the PDF text for jargon.

**What did not change.** The rule sets, their precise legal descriptions,
dates, stored event types and the ledger. The government written-summary
template keeps its wording, because it is the prescribed letter. "Awaab's Law"
is still named once where it explains why the time limits exist.

**The PDF** now leads with a one-line explanation, uses a five-column table
("What they had to do / Time allowed / Due by / Done on / Result", with results
"Done in time", "Done, but late", "Not done in time", "Not needed", "Not due
yet"), explains "working days", shows each step's date on its own line, and
puts any letters after the photos list.
