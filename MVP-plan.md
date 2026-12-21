HousingLedger MVP — Product Requirements Document
31 Oct 2026 · @Pavan Yeluri
1. Overview
HousingLedger MVP is a web app where social housing tenants report damp, mould and emergency hazards, and landlord staff resolve them against Awaab's Law deadlines. Every step is written to a tamper-evident ledger that either side can export as evidence.
Problem. Tenant reports get lost across phone calls, emails and messages. Landlords struggle to prove they met statutory deadlines. Housing Ombudsman cases are decided on evidence that is often incomplete.
MVP goals
1. A tenant submits a complete, structured hazard report in under 5 minutes.
2. Landlord staff see every open case with a live countdown to each legal deadline.
3. Every case produces an exportable, verifiable evidence pack.
Pilot success metrics
Metric
Target
Reports complete on first submission (no follow-up needed for photos or details)
80% or more
Deadline calculations matching the test fixtures
100%
Time to export a case evidence pack
Under 30 seconds
Pilot adoption
1 landlord, 20 or more tenants
AWS running cost at pilot scale
Under $15 per month
Notes for Claude Code
• Treat this PRD as the source of truth. Where it is ambiguous, pick the simplest option and record it in DECISIONS.md.
• Do not build anything listed as out of scope (section 3).
• Deadline logic (section 6) must be pure, deterministic functions with full unit-test coverage.
• Region: AWS eu-west-2 (London) for all resources. Use infrastructure as code; AWS CDK in TypeScript is preferred.
• Claude Code chooses the frontend framework and must justify the choice in DECISIONS.md. It must be mobile-first and responsive.
2. Personas, roles and organisations
One deployment serves any number of landlord organisations (a multi-tenant SaaS). Each organisation sees only its own properties, tenants and cases. Isolation is enforced on every query by an org_id taken from the user's authentication token, never from the request body.
Role
Who
Can do
Tenant
A resident of a property
Report hazards, add photos and comments, track case status, download their own evidence and escalation pack
Landlord admin
The person who registers the organisation
Everything staff can do, plus: manage organisation settings, add properties (single or CSV upload), invite staff, generate tenant invites
Landlord staff
Case officers, repairs or compliance staff
Triage and classify cases, log investigations, send written summaries, record "made safe" and closure, export evidence packs
Registration
• At sign-up the user chooses a persona: I'm a tenant or I'm a landlord / housing provider.
• Landlord sign-up creates a new organisation with its name, a contact email for repairs, and an optional Regulator of Social Housing registration number. The person signing up becomes its admin.
• Tenant sign-up, linked mode: the tenant enters an invite code (or opens an invite link) issued for a specific property. This ties the tenant to the right landlord and stops fake or misdirected reports.
• Tenant sign-up, unlinked mode: if the tenant's landlord is not on HousingLedger, the tenant can still sign up, enter their address and the landlord's repairs email address, and send reports by email (see Flow F in section 4).
• One user can hold several memberships, for example a tenant who later moves to a property run by another landlord. The tenant's case history stays with the tenant account.
3. Scope
The MVP covers hazard reporting and the Awaab's Law Phase 1 deadlines for social housing in England, nothing more.
In scope
• Tenant and landlord personas, with any number of organisations
• Hazard reports for damp and mould, plus emergency hazards
• Guided photo capture and an AI photo quality check
• Case lifecycle with a deadline clock that understands working days
• Hash-chained, append-only case ledger, with evidence files stored in S3 Object Lock
• Email notifications to tenants and staff
• Case evidence pack (PDF plus a verification manifest)
• Tenant escalation pack: a complaint letter template and Housing Ombudsman guidance
• Unlinked mode: the tenant emails their report to a landlord who is not on the platform
• An AI-drafted written summary that staff edit before sending (should-have)
Out of scope for the MVP
• WhatsApp and SMS
• A contractor role
• Native mobile apps
• Payments and billing
• Integration with housing management systems
• Behaviour scores for tenants (the Portable Housing Identity idea)
• Predictive risk indicators
• Private rented sector rules, and Wales, Scotland or Northern Ireland
• Any AI decision about how serious a hazard is
The data model must still allow later hazard types and rule sets without a redesign (section 6).
4. Core user flows
Six flows cover the MVP. Each step that changes a case writes a ledger event (section 8).
Flow A: landlord onboarding
1. Admin signs up, creates the organisation and turns on MFA.
2. Admin adds properties one at a time or by CSV upload (address, postcode, unit reference).
3. Admin invites staff by email.
4. Admin generates a tenant invite code or link per property and shares it with residents by letter or email.
Flow B: tenant onboarding (linked)
1. Tenant opens the invite link or enters the code.
2. Tenant creates an account (email and password, with email verification).
3. The system shows the property address for the tenant to confirm, then links tenant, property and organisation.
Flow C: tenant reports a hazard
1. Tenant chooses a hazard type: damp and mould, or another emergency (gas smell, electrical danger, no heating or hot water, water leak, structural danger, other).
2. For emergencies, the app first shows a fixed banner telling the tenant to phone the landlord's emergency line, and 999 if anyone is in danger. They can still submit the report.
3. Guided questions: which room, roughly how big the affected area is, how long it has been there, whether it is getting worse, and whether anyone in the household is at higher health risk (section 10).
4. Guided photos: one wide shot of the room, one close-up, and one of where it seems to start, with up to 10 photos in total.
5. The AI quality check runs. Within a few seconds it gives tips such as "photo too dark" or "add a wide shot". The tenant can fix them or submit anyway.
6. On submission, the system sets the awareness timestamp, starts the clocks (section 6), and emails a receipt to the tenant with a case reference.
Flow D: staff handle a case
1. A new case appears in the queue with its countdown.
2. Staff triage it and record a classification: emergency, significant hazard, or not significant. Each classification needs a short written reason.
3. Staff log the investigation (visit or virtual assessment) with notes and photos.
4. Staff send the written summary to the tenant, optionally starting from an AI draft they then edit.
5. Staff record "made safe", or "alternative accommodation offered", followed by any further works.
6. Staff close the case, and the tenant can confirm the outcome or dispute it.
Flow E: tenant escalation
1. If any deadline is missed, or the tenant disputes the closure, the tenant sees an Escalate option.
2. The system creates a complaint letter template addressed to the landlord's complaints process, filled with the case timeline.
3. It also produces a factual guide to escalating to the Housing Ombudsman once the landlord's process is finished, and an evidence pack for the tenant. It does not give legal advice.
Flow F: unlinked landlord (by email)
1. Tenant fills in the same report and gives the landlord's repairs email address.
2. The system sends the report by email through SES, with a secure link to view the photos and a unique case reference.
3. The SES delivery event is stored as evidence that the email was delivered. Staff responses are not tracked, so this mode keeps the tenant's timeline only.
4. The email invites the landlord to join HousingLedger, and if they join, the case moves into their organisation.
5. Functional requirements
Priority: M = must have for the pilot, S = should have.
ID
Module
Requirement
Priority
FR-01
Auth
Email and password sign-up with email verification, persona choice at sign-up, MFA required for landlord roles
M
FR-02
Orgs
Create an organisation, invite staff by email, assign the admin or staff role
M
FR-03
Properties
Add or edit properties, bulk CSV import with row-level validation errors
M
FR-04
Invites
Single-use or limited-use tenant invite codes per property, with an expiry date and a way to revoke them
M
FR-05
Reports
Hazard report wizard (Flow C) that saves drafts
M
FR-06
Uploads
Direct-to-S3 uploads using presigned URLs; JPEG, PNG and HEIC accepted, up to 10 MB each and 10 per report; images converted and EXIF location stripped
M
FR-07
AI
Photo quality check and staff-facing report summary (section 7); the report can always be submitted even if the AI fails
M
FR-08
Cases
Case states and transitions as listed in section 8; illegal transitions rejected by the API
M
FR-09
Clock
Deadlines computed from the rule set, shown as countdowns, with amber at 50% elapsed and red at 80% or when breached
M
FR-10
Ledger
Every state change, upload, message and export is written as a hash-chained event; a "verify" endpoint recomputes the chain
M
FR-11
Notifications
Emails for receipt, status changes, written summary, and deadline warnings to staff at 50% and 80% elapsed
M
FR-12
Dashboard
Staff queue sortable by time left, with filters for status, classification and property
M
FR-13
Evidence pack
PDF case timeline, photos, ledger extract and a JSON manifest of SHA-256 hashes
M
FR-14
Escalation
Tenant complaint letter template and Ombudsman guidance page (Flow E)
M
FR-15
Unlinked mode
Email report delivery with stored SES delivery events (Flow F)
M
FR-16
Messaging
Case comment thread between tenant and staff, each message written to the ledger
M
FR-17
AI draft
Draft the written summary from investigation notes; staff must edit or approve it before sending
S
FR-18
Reporting
Organisation-level export (CSV) of cases and deadline performance
S
6. Compliance clock rules
The clock applies Awaab's Law Phase 1, which has been in force for social housing in England since 27 October 2025. Rules are stored as versioned data, not hard-coded, so later phases can be added as a new rule set.
Rule
Starts when
Deadline
Emergency hazard: investigate and make safe
Landlord becomes aware (report submitted)
24 hours (calendar hours)
Significant damp and mould: investigate
Landlord becomes aware
10 working days
Written summary to tenant
Investigation concluded
3 working days
Make safe, where a significant hazard is confirmed
Investigation concluded
5 working days
Further works
Made safe
"Reasonable time" (configurable, open question)
Sources: Shelter, East Suffolk Council, summary of the GOV.UK announcement.
Calculation rules
• A working day is Monday to Friday, excluding England and Wales bank holidays. Load these from https://www.gov.uk/bank-holidays.json, cache them, and keep a checked-in fallback copy.
• Awareness timestamp: in linked mode, the server time when the report is submitted. In unlinked mode, the SES delivery event time.
• Default counting convention: working-day counting starts on the next working day after awareness, and the deadline falls at 23:59:59 UK time on the last working day. This must be confirmed by a legal or compliance reviewer before the pilot (section 14).
• All timestamps are stored in UTC and shown in Europe/London time, with daylight saving handled correctly.
• Conservative default: every damp and mould report starts the 10-working-day investigation clock at once, before triage. A product-level alert also asks staff to triage within 1 working day. That alert is a product target, not a legal deadline, and is labelled as such.
• Classifying a case as "not significant" stops the Awaab's Law clocks but keeps the case open as a normal repair. The decision and its written reason go to the ledger.
• When a deadline is breached, a deadline_breached event is written to the ledger and the tenant's Escalate option is unlocked.
Implementation
• Put the logic in a pure clock module: computeDeadlines(ruleSet, events, holidays) -> Deadline[].
• Deadlines are recomputed from the event log, never stored as the only source of truth.
• EventBridge Scheduler creates one-off schedules for the 50% and 80% warnings and for each due time, and cancels them when the step completes.
7. AI-assisted intake
The AI improves the quality of reports. It never classifies, prioritises or judges how serious a hazard is; landlord staff make every one of those decisions.
What the AI does
1. Photo quality check (tenant-facing): for each photo it returns its role, whether it is usable, and plain-English fixes.
2. Report summary (staff-facing): it combines the answers and photos into a short neutral description, clearly labelled "AI summary, check against photos".
3. Written summary draft (should-have): it turns investigation notes into a draft letter that staff edit before sending.
Output contract (validate with a JSON schema, and reject output that does not match)
{
  "photo_id": "string",
  "role": "wide | closeup | source | other",
  "usable": true,
  "issues": ["too_dark", "blurry", "no_context", "person_visible"],
  "tenant_tip": "string, 20 words or fewer, plain English",
  "visible_features": ["black spotting", "peeling paint"]
}
Guardrails
• Never output words like severity, risk level, "not serious" or "significant". Add a post-filter test that rejects such words.
• If the AI fails or times out (after 10 seconds), the report is still accepted and the AI step is skipped.
• Log the model ID, prompt version and input hashes in the ledger event for every AI output.
• Tips nudge tenants to avoid photographing people. A person_visible flag prompts the tenant to retake the photo but does not block submission.
• Limit cost to one AI call per photo plus one summary per report; set a hard monthly Bedrock spend alarm.
Model and data residency
• Use Amazon Bedrock with a vision-capable model. Prefer in-region inference in eu-west-2, or EU-only cross-region inference if needed. Confirm where data is processed and record it in DECISIONS.md.
• Do not use prompts or outputs for training, and do not send data to any third party outside AWS.
Evaluation (required before the pilot)
• Build a golden set of 50 or more labelled photos (usable or unusable, plus role).
• Targets: role accuracy of 85% or more, and at most 10% of usable photos wrongly flagged as unusable.
• Run the evaluation in CI whenever the prompt or model changes.
8. Data model
Use DynamoDB on-demand. Claude Code designs the key schema from the access patterns below, and every item carries org_id, except tenant-owned unlinked cases, which carry owner_user_id.
Entity
Key fields
Organisation
org_id, name, repairs_email, emergency_phone, rsh_reg_no, created_at
User
user_id (Cognito sub), email, persona
Membership
user_id, org_id, role (admin, staff or tenant), property_id (tenants only), status
Property
property_id, org_id, address_lines, postcode, unit_ref
Invite
code_hash, org_id, property_id, max_uses, uses, expires_at, revoked
Case
case_id, org_id or owner_user_id, property_id, mode (linked or unlinked), hazard_type, state, classification, awareness_at, rule_set_version
Attachment
attachment_id, case_id, s3_key, sha256, mime, size, uploaded_by, ai_check
CaseEvent (ledger)
case_id, seq, event_type, actor_id, actor_role, at, payload, prev_hash, hash
Deadline (derived, cached)
case_id, rule_id, due_at, status (open, met or breached)
RuleSet
version, effective_from, rules (JSON)
Required access patterns
1. Open cases for an organisation, sorted by the nearest due date.
2. Cases for a tenant.
3. Ledger events for a case, in order of seq.
4. Properties for an organisation.
5. Look up an invite by its code hash.
Case states
From
Event
To
draft
submitted
reported
reported
classified (emergency or significant)
triaged
reported
classified (not significant)
normal_repair
triaged
investigation_logged
investigated
investigated
summary_sent
summary_sent
summary_sent
made_safe or alt_accommodation_offered
made_safe
made_safe
further_works_done
resolved
resolved
tenant_confirmed or no response for 10 working days
closed
resolved or closed
tenant_disputed
disputed
disputed
staff_responded
resolved
Ledger integrity
• hash = SHA-256(prev_hash || canonical_json(event_without_hash)), using RFC 8785 JSON canonicalisation. The first event uses a fixed genesis value as prev_hash.
• Appends use a DynamoDB conditional write on seq, so there are no gaps or overwrites. The app's IAM role cannot update or delete ledger items.
• Upload events include the file's SHA-256. Files sit in an S3 bucket with Object Lock and versioning.
• Daily anchor: a scheduled job writes each organisation's latest case hashes to a separate Object Lock bucket. Rewriting a whole chain then becomes detectable.
• GET /cases/{id}/verify recomputes the chain and file hashes and returns pass or fail with the first event that broke.
9. Architecture and AWS stack
The whole MVP runs serverless in eu-west-2, so it costs almost nothing when idle and fits the $100 credit.
Browsers upload photos straight to S3; each upload event triggers the AI worker, and Scheduler fires the notifier at each deadline step.
Cost guardrails (must follow)
• No NAT Gateway, no Lambdas inside a VPC, no RDS or Aurora, no always-on EC2 or containers.
• AWS Budget alerts at $10 and $25, created in M0 before any other resource.
• CloudWatch log retention of 14 days; S3 lifecycle rules for temporary uploads.
• A hard limit on AI calls per report, and a monthly Bedrock spend alarm.
• Use SSM Parameter Store (free standard tier) instead of Secrets Manager where possible.
• Request SES production access early; new accounts start in the sandbox and can only email verified addresses.
Environments: dev and prod as separate CDK stacks, ideally in separate AWS accounts. Only prod uses S3 Object Lock compliance mode, and only once retention is decided (section 14).
10. Security, privacy and legal guardrails
HousingLedger handles health information about vulnerable residents, so security and UK GDPR are must-haves for the MVP, not later additions.
Security
• Every API handler derives org_id and role from the Cognito token. Add automated tests proving that a user from one organisation cannot read or change another organisation's data, for every endpoint.
• MFA is required for landlord admin and staff accounts.
• S3 buckets block public access and are only reachable through short-lived presigned URLs (15 minutes or less).
• Encrypt data at rest (DynamoDB and S3 defaults) and use TLS everywhere.
• Grant least-privilege IAM per Lambda. No role may delete or update ledger items.
• Rate-limit sign-up, invite redemption and report submission.
• Keep secrets in SSM Parameter Store (standard tier); never put them in code.
Privacy (UK GDPR)
• All personal data stays in eu-west-2.
• Roles: for linked cases, the landlord is the controller and HousingLedger is its processor, so a data processing agreement is needed. For unlinked cases, HousingLedger is the controller.
• Special category data: the household health-risk question collects health data. Store only flags (child under 5, adult over 65, pregnancy, respiratory condition, weakened immune system, other), each optional, and record the Article 9 lawful basis in a DPIA.
• Strip EXIF location data from photos.
• Users can view and export their own data. Deleting an account removes personal data while keeping a pseudonymised ledger, as described in the privacy notice. The exact approach is an open question.
• Before the pilot: register with the ICO (data protection fee), complete a DPIA, and publish a privacy notice and terms.
Legal guardrails
• The app never gives legal advice and never decides whether a hazard is significant. Show a disclaimer on the escalation pack and the evidence pack.
• Write the escalation pack as factual guidance with links to the Housing Ombudsman and Shelter. Keep the template text versioned and reviewed.
• Show emergency banners above every emergency hazard flow (call the landlord's emergency line; call 999 if anyone is in danger).
11. Non-functional requirements
Area
Requirement
Accessibility
WCAG 2.2 AA; plain English aimed at a reading age of about 9; usable on a small Android phone over 3G
Performance
API p95 under 500 ms (excluding AI); report submit to receipt email under 60 seconds
Availability
99.5% target; no single always-on server
Scale (pilot)
5 organisations, 1,000 tenants, 200 open cases, 2,000 photos per month
Cost
Under $15 per month at pilot scale; AWS Budget alerts at $10 and $25
Observability
Structured JSON logs with case_id and org_id; 14-day log retention; alarms on Lambda errors, failed SES sends and failed scheduler runs
Backup
DynamoDB point-in-time recovery turned on; S3 versioning
Code quality
TypeScript strict mode, linting, and CI that runs unit, integration and AI-eval tests on every pull request
12. Acceptance criteria and tests
The MVP is done when every scenario below passes as an automated test, with fixed clocks and fixed bank-holiday data.
#
Scenario
Expected result
AC-01
Damp report submitted Monday 10:00, no bank holidays
Investigation due 23:59:59 on the Monday two weeks later
AC-02
Report submitted Friday 18:00 before a bank holiday Monday
Counting starts Tuesday; the deadline skips the holiday
AC-03
Report submitted on a Sunday
Counting starts Monday
AC-04
Emergency report at 22:00
Deadline exactly 24 calendar hours later; the daylight-saving change is handled
AC-05
Investigation concluded on a Wednesday
Summary due Monday (3 working days later); make-safe due the following Wednesday (5 working days later)
AC-06
Any ledger event payload changed directly in DynamoDB
/verify fails and names that event
AC-07
Photo file replaced in S3
Object Lock blocks it; /verify flags any hash mismatch
AC-08
Staff user of organisation A requests a case of organisation B
404 response, and the attempt is logged
AC-09
Bedrock times out
Report is accepted; AI fields are empty; an ai_skipped event is written
AC-10
AI output contains a banned severity word
Output rejected; nothing is shown to the tenant
AC-11
Unlinked report sent
SES delivery event stored and visible in the tenant's timeline
AC-12
Deadline passes without the step being done
deadline_breached event written; staff email sent; tenant sees Escalate
AC-13
Evidence pack exported
PDF and manifest produced; hashes in the manifest match the stored files
AC-14
Invite code used past its limit, or expired
Rejected with a clear message
AC-15
Illegal transition (for example, reported straight to closed)
API rejects it; no ledger event is written
Other test layers
• Unit tests for clock, ledger and the state machine, with at least 95% branch coverage.
• Integration tests against the deployed dev stack.
• One end-to-end browser test covering Flows A, B, C and D.
• The AI eval suite from section 7.
13. Build order
Build in this order. Each milestone ends with its tests passing and the stack deployed to dev.
1. M0, foundations: repository, CDK stacks, CI, AWS Budget alerts, Cognito, an empty API with a health check, and the frontend shell.
2. M1, core logic (no UI): the clock module with all AC-01 to AC-05 tests, the ledger module with verification, and the case state machine.
3. M2, organisations and properties: Flow A, invites and Flow B, plus the cross-organisation isolation tests.
4. M3, reporting: the Flow C wizard, S3 uploads with Object Lock, receipt emails, and deadline scheduling.
5. M4, staff workflow: Flow D, the dashboard, messaging, and deadline warning emails.
6. M5, AI: photo quality check, report summary and the evaluation suite, then the AI summary draft (should-have).
7. M6, evidence and escalation: evidence pack, /verify, Flow E, and Flow F (unlinked email).
8. M7, pilot readiness: accessibility audit, load test at pilot scale, privacy notice, DPIA inputs, and seed demo data.
14. Open questions and future phases
Open questions (resolve before the pilot)
[ ] Confirm the working-day counting convention and what counts as the "aware" moment with a housing solicitor or the pilot landlord's compliance lead.
[ ] Set the "reasonable time" default for further works.
[ ] Choose evidence retention periods and the S3 Object Lock mode. Use governance mode in dev, because compliance mode cannot be undone.
[ ] Decide what account deletion does to ledger entries (pseudonymise or keep).
[ ] Choose the Bedrock model and confirm where its data is processed.
[ ] Settle the processor and data processing agreement terms with the pilot landlord.
Future phases
• Awaab's Law later phases, which extend to more hazard types from October 2026 and again in 2027, added as new rule sets.
• WhatsApp and SMS notifications.
• A contractor role with job updates.
• Integration with housing management systems.
• Private rented sector rules, once Awaab's Law is extended to that sector.
• Billing and subscription tiers.