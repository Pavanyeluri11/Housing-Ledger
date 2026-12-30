# HousingLedger: roadmap

Written 2026-12-24 by the product-strategist agent. Items are in priority order. The reasons are in [`STRATEGY.md`](STRATEGY.md) and the evidence is in [`RESEARCH.md`](RESEARCH.md). Source codes such as [G1] and [O1] refer to the source list in RESEARCH.md.

Every item is **proposed**. Only the owner approves items, by changing an item's status to `approved`. Statuses the build agent uses: `in progress`, `built`, `deployed`, `blocked`.

HL-001 to HL-005 are specified in full. The rest are shorter and will need more detail before they are built.

---

### HL-001: Awaab's Law Phase 2 rule set (in force since 30 Nov 2026)
- **Status:** deployed (2026-12-25, dev stack ap-southeast-2, fake data only; legal review of the rule set still outstanding)
- **Why:** The product is sold as an Awaab's Law clock, but it only knows Phase 1 rules. Since 30 Nov 2026 the law also covers significant hazards of excess cold, excess heat, falls, structural collapse, fire and explosions, electrical hazards and domestic hygiene. Emergency hazards now cover every HHSRS hazard except overcrowding. The law also adds a statutory duty to begin supplementary preventative work within 5 working days, with a 12-week backstop [G1 sections 1, 4.1, 8.2 and 15.1]: https://www.gov.uk/government/publications/awaabs-law-phase-2-guidance-for-social-housing-landlords/awaabs-law-phase-2-guidance-for-social-landlords. Landlords say they are not ready for Phase 2 [T1]. Today a landlord using HousingLedger would get no clock at all for a significant excess-cold case.
- **For:** landlord staff, landlord admin, tenant (deadline display)
- **Build:**
  - **Data:** separate *what the hazard is* from *how urgent it is*.
    - Add a `HazardCategory` type in `backend/src/domain/types.ts`:
      - `damp_mould`, `excess_cold`, `excess_heat`, `falls`, `structural_collapse`, `fire_explosion`, `electrical`, `domestic_hygiene`
      - `other_hhsrs`: emergency-only, for HHSRS hazards not yet covered for "significant"
    - Keep the existing `HazardType` values readable for old cases.
    - Add a mapping from old to new: `gas_smell` to `fire_explosion`; `electrical_danger` to `electrical`; `no_heating_hot_water` to `excess_cold`; `water_leak` to `damp_mould`; `structural_danger` to `structural_collapse`; `other_emergency` to `other_hhsrs`. This mapping is a proposal and needs owner sign-off.
    - Tenants still choose plain-English options in the wizard. Each option maps to a category plus an "I think this is an emergency" flag.
  - **Rule set:** add `backend/src/clock/rule-sets/awaab-phase-2.ts` with version `awaab-phase2-2026-11-30` and `effective_from: '2026-11-30'`.
    - **Emergency**, any category: investigate **and** make safe within 24 calendar hours of awareness.
    - **Significant, investigate:** 10 working days from awareness. Applies to the 8 significant categories. Like Phase 1, it starts at once on report and stops only if the case is triaged out of scope.
    - **Written summary:** 3 working days after each investigation concludes. Exemption: see HL-005.
    - **Relevant safety work:** 5 working days after an investigation finds a significant hazard.
    - **New statutory rule `spw_begin_5wd`:** begin supplementary preventative work, or record `spw_steps_taken`, within 5 working days of the investigation concluding. Applies to both significant and emergency hazards.
    - **New statutory rule `spw_begin_backstop_12w`:** if `spw_steps_taken` was recorded but work has not begun, it must begin within 12 weeks of the investigation concluding. Implement as 84 calendar days ending at 23:59:59 Europe/London. Mark as needing legal confirmation.
    - **Product target:** "complete supplementary preventative work within a reasonable time". It stays a configurable product target, never shown as a statutory deadline. It replaces `further_works_reasonable_time_provisional`, which starts from `made_safe`.
    - **Product target:** keep `triage_target_1wd` as it is.
    - Each `Rule` gets `source_url` and `source_section` fields. Fill them with [G1] section references.
  - **Rule-set selection:** add a pure function `selectRuleSet(awarenessAt, hazardCategory)` in `backend/src/clock/`.
    - It returns Phase 1 for awareness before 2026-11-30T00:00 Europe/London, and Phase 2 from then on.
    - This follows the transitional provisions [G1 section 12]: duties apply when the landlord becomes aware after the relevant time.
    - The chosen version is stored on the case (`rule_set_version` already exists) and written in the `submitted` or `case_opened` ledger event payload.
  - **State machine:** `state-machine/case-state-machine.ts`.
    - Add event types `spw_begun`, `spw_steps_taken` and `spw_completed`. Keep `further_works_done` as an alias of `spw_completed` for old cases.
    - `made_safe` must no longer be the only route out of `summary_sent`. If the summary is exempt (HL-005), the case can go straight from `investigated` to `made_safe`.
  - **Frontend:**
    - Update the hazard picker in `ReportWizardPage.tsx`, `HazardIcon.tsx` and the Timeline wording.
    - `DeadlineCountdown` shows a "Phase 2 rules" label and the source link for each deadline.
  - **Local:** register any new routes in `local/server.ts` if added. None are expected.
- **Not in scope:**
  - Phase 3 hazards. Wait for the final regulations (HL-012 covers the update process).
  - Private-rented or licence rules.
  - Deciding a hazard's severity with AI.
  - Migrating real data. There is none.
- **Done when:**
  - All existing Phase 1 tests (AC-01 to AC-05) still pass unchanged against `awaab-phase1-2025-10-27`.
  - A case with category `excess_cold` and awareness at 2026-12-24 10:00 Europe/London gets an investigation deadline of 2027-01-12 23:59:59 Europe/London. That date skips 25 Dec, 28 Dec (substitute day) and 1 Jan 2027.
  - A case with category `excess_cold` and awareness at 2026-11-29 12:00 gets Phase 1 rules, and therefore no significant-investigation clock.
  - A case with category `falls` classified as emergency gets one 24-calendar-hour deadline covering investigate and make safe, and it handles a clock change correctly.
  - An investigation concluding on Wed 2026-12-23 that finds a significant hazard produces: written summary due 2026-12-30; safety work due 2027-01-04; SPW-begin due 2027-01-04.
  - Recording `spw_steps_taken` on 2027-01-04 produces a 12-week backstop deadline of 2027-03-17 23:59:59 for an investigation concluding on 2026-12-23. That is 84 calendar days after day 0.
  - `selectRuleSet` has unit tests at the boundary: 2026-11-29 23:59:59 and 2026-11-30 00:00:00 Europe/London.
  - Every statutory rule has a non-empty `source_url`. A unit test fails if any is missing.
  - No product-target rule can render with the words "legal deadline". A test checks the UI label mapping.
  - `npm test` and `npm run typecheck` are clean.
- **Size:** M
- **Moat:** deepens "rules kept current faster than incumbents". It is also table stakes: without it the product is wrong today.
- **Risks / needs a decision:**
  - **Legal review** of the rule set (owner decision, cost unknown), especially:
    - the 12-week backstop counting
    - whether "begin" can be satisfied by "steps taken"
    - the old-to-new hazard mapping
  - The regulations' own text was not readable in research (legislation.gov.uk blocked automated access). A person should check the amended regulations against [G1] before any customer relies on this.
  - Owner decides whether to show the "Phase 2" label to tenants.

### HL-002: Staff can log a hazard report from any channel, with the real awareness time
- **Status:** deployed (2026-12-27, dev stack ap-southeast-2; `tenantContact` and reporter names not stored pending owner decision, DECISIONS.md D14)
- **Why:** The legal clock starts when the landlord becomes aware, through *any* route [G1 section 4]:
  - tenant phone calls
  - staff on visits
  - contractors
  - solicitors' letters of claim ("Day Zero", [G1 section 13.3])
  - the Ombudsman
  - neighbours or advocates

  Today only a tenant with an invite code can create a case (`POST /cases` uses `tenantAuthorizer`). In the Ombudsman's first 55 Awaab's Law cases, triage failed in 65% and landlords missed material changes in 45% [O1]: https://www.housing-ombudsman.org.uk/app/uploads/2026/11/Awaabs-Law-Insight-Report-December-2026.pdf. A tool that sees only app reports cannot be the landlord's record.
- **For:** landlord staff, landlord admin
- **Build:**
  - **API:** new route `POST /orgs/{orgId}/cases` in `backend/src/handlers/staff-open-case.ts`, registered in `infra/lib/api-construct.ts` with `landlordAuthorizer` and `grantTable: 'readwrite'`, and also added to `local/server.ts`. Body:
    - `propertyId` (required, must belong to the org)
    - `channel`, one of: `phone`, `email`, `letter`, `in_person_staff`, `contractor`, `third_party_rep`, `letter_of_claim`, `ombudsman_or_regulator`, `other`
    - `awarenessAt` (ISO; required)
    - `awarenessReason` (required if `awarenessAt` is more than 1 working day before now)
    - `reportedBy` (`{ role: 'tenant' | 'household_member' | 'staff' | 'contractor' | 'representative' | 'solicitor' | 'regulator' | 'other', name? }`)
    - `hazardCategory` (from HL-001)
    - `reportedAsEmergency` (boolean)
    - `description`
    - `householdFlags` (same optional flags as the tenant wizard)
    - `tenantContact` (optional)
  - **Validation:**
    - `awarenessAt` must not be in the future, and not before the property was added, unless `awarenessReason` is given.
    - `org_id` comes from the JWT, never from the body (D5).
  - **Ledger:** a new event type `case_opened` with payload `{ channel, reportedBy, awarenessAt, enteredAt, awarenessReason?, rule_set_version }`. The awareness timestamp used by the clock is `awarenessAt`. `enteredAt` is the server time. Both appear on the timeline, so late logging is visible rather than hidden.
  - **Case record:** add `mode: 'staff_logged'` alongside `linked`. A case can exist with no tenant account. Add a "Link a tenant" action that reuses invite creation, so the tenant can later see the same case.
  - **Attachments:** staff can upload photos and documents (letters of claim, emails) using the existing presign and confirm routes.
  - **Frontend:** a "Log a report" button on `CaseListPage`, opening a new page `StaffLogReportPage.tsx`. It has a channel picker, a date-and-time picker defaulting to now, and the same hazard questions as the tenant wizard, in staff wording. The emergency banner text is adapted for staff ("If anyone is in danger…").
  - **Queue:** the case list shows the channel icon, and filters by channel.
- **Not in scope:**
  - Inbound email parsing or a phone system integration.
  - Contractor logins.
  - Bulk import of open cases (HL-013).
  - Any AI classification of the report.
- **Done when:**
  - A landlord admin can log a phone report for one of their properties, and the case appears in the queue with deadlines computed from `awarenessAt`, not from the entry time.
  - A report with `awarenessAt` 3 working days ago and no `awarenessReason` is rejected with 400. With a reason it is accepted, and the timeline shows both "Landlord aware" and "Logged in HousingLedger" times.
  - `awarenessAt` in the future is rejected with 400.
  - A staff user of org A cannot open a case on a property of org B. The response is 404 and the attempt is logged (same as AC-08).
  - The `case_opened` event passes `/verify`, and is included in the evidence pack.
  - A tenant linked later sees the case and its full timeline in their case list.
  - A `letter_of_claim` channel case shows a "Day Zero: letter of claim received" label on the timeline.
  - The tests cover all of the above.
- **Size:** M
- **Moat:** makes HousingLedger the system of record for *all* Awaab's Law cases, not just app reports. This adds to evidence gravity.
- **Risks / needs a decision:**
  - Staff can enter past awareness times. That is legally necessary, but the dates can be abused. The visible `enteredAt` and the reason field are the safeguard. Owner to confirm this is acceptable.
  - Staff-entered household health flags are special-category data. The DPIA must cover them.

### HL-003: Structured triage record (decision, reasons, household vulnerability, property history)
- **Status:** proposed
- **Why:**
  - The Ombudsman's key takeaways [O1]:
    - "assess the risk to the household, not just the condition of the property": 38% of cases did not show vulnerability was considered
    - "make decisions traceable through clear records": records were missing in 55% of cases
    - repeated mould washes "did not prompt a deeper look", because each report was treated in isolation
  - The guidance says triage must use "all relevant information about the tenant and their home", including previous reports and stock records [G1 section 4.4].
  - Today `classified` takes only a classification and a free-text reason.
- **For:** landlord staff
- **Build:**
  - **Event payload:** replace the `classified` payload with a validated structure. Keep reading old payloads.
    - `hazardCategories[]`: one or more, from HL-001
    - `outcome`, one of:
      - `potential_emergency`
      - `potential_significant`
      - `out_of_scope`, with a required `outOfScopeReason` from this list: `not_landlord_responsibility`, `tenant_breach`, `licence_not_tenancy`, `fire_safety_order_common_parts`, `cladding_work`, `no_risk_of_significant_harm`, `other`. Each needs free text.
    - `vulnerabilityConsidered`: required, `{ flags[], source: 'tenant_report' | 'existing_records' | 'third_party' | 'none_known', notes }`
    - `informationConsidered[]`, a checklist: `photos`, `previous_cases_at_property`, `tenancy_records`, `stock_condition`, `conversation_with_tenant`, `third_party_info`
    - `reasons` (required free text)
    - `decidedBy` (from the JWT)
  - **API:** keep `POST /cases/{caseId}/events`. Add schema validation for `classified` in `add-case-event.ts`.
  - **Property history:** a new route `GET /orgs/{orgId}/properties/{propertyId}/cases` (landlord, read). It returns past and open cases at the same property, with hazard, dates and outcome. Register it in infra and in local.
  - **Frontend:** a triage panel on `CaseDetailPage` replaces the classification buttons. It shows the "Previous reports at this address" list above the form. Submission is blocked until the vulnerability and reasons fields are filled. Staff wording reminds them that the clocks are maximums and that they should act faster when circumstances require [G1 section 4.1].
  - **Clocks:** `out_of_scope` stops the Awaab's Law clocks, as `not_significant` does today. The case stays open as a normal repair.
- **Not in scope:**
  - AI suggestions of an outcome (banned by product rule).
  - A risk-matrix scoring engine.
  - HHSRS scoring.
  - Importing tenant vulnerability data from the HMS.
- **Done when:**
  - A `classified` event without `vulnerabilityConsidered` or `reasons` is rejected with 400, and no ledger event is written.
  - `out_of_scope` without `outOfScopeReason` is rejected.
  - The triage panel lists earlier cases at the same property, including closed ones, newest first. The list contains only that org's cases.
  - `out_of_scope` stops the statutory clocks but not the triage product target.
  - The evidence pack shows the full triage record in plain English.
  - Old cases with the old `classified` payload still render and still verify.
  - The tests cover all of the above.
- **Size:** M
- **Moat:** none on its own (table stakes), but it is the content that makes the evidence pack worth having.
- **Risks / needs a decision:**
  - Owner to confirm the out-of-scope reasons list against the regulations (legal review alongside HL-001).
  - Storing more health information raises the DPIA bar. Keep the fields optional where the law does not need them.

### HL-004: Material change, renewed and further investigations, plus a reasonable-endeavours log
- **Status:** proposed
- **Why:**
  - The law has four kinds of investigation:
    - a **material change** restarts the clocks
    - a tenant can ask for an in-person **renewed** investigation after a remote one, within 10 working days of asking
    - **further** investigations must be "as soon as reasonably practicable"

    [G1 section 5.1]
  - The only defence is "all reasonable endeavours", which landlords "will need to be able to evidence". That includes access attempts with 24-hour written notice, contractor and materials delays, and approvals [G1 sections 5.2 and 11].
  - The landlord must keep the tenant updated (reg 14), and give safety advice if the household stays (reg 17) [G1 section 15.1].
  - The Ombudsman found 45% of cases missed a material change, and 29% had wasted appointments [O1].
  - Today's state machine supports exactly one linear investigation and has no access or delay log.
- **For:** landlord staff, tenant
- **Build:**
  - **Investigation cycles:** model a case as one or more cycles. Each cycle has its own clocks.
    - New event `material_change_reported` (staff or tenant), with `{ description, source, newHealthInfo? }`. It opens a new cycle.
      - If the case is not closed, the state returns to `reported`.
      - If it is closed, the case reopens into `reported`. That needs a new transition from `closed` and `resolved`.
      - A new standard 10-working-day investigation clock starts from the event time, or a 24-hour clock if the report is flagged as an emergency.
    - New event `renewed_investigation_requested` (tenant or staff), allowed only after an `investigation_logged` with `mode: 'remote'`. It starts a 10-working-day clock from the request.
    - `investigation_logged` gains:
      - `type`: `standard`, `emergency`, `renewed` or `further`
      - `mode`: `remote` or `in_person`
      - `findings`: `significant`, `emergency` or `none`
      - `relevantSafetyWork`
      - `supplementaryWork`
      - `furtherInvestigationNeeded`: boolean
    - New event `further_investigation_required`. It has no fixed clock, but shows as "as soon as reasonably practicable" with days elapsed. The original safety-work clock keeps running.
  - **Rule engine:** `computeDeadlines(ruleSet, events, holidays)` computes deadlines per cycle. Deadlines from earlier cycles stay visible, marked superseded. Deadlines are still recomputed from the event log (PRD section 6).
  - **Reasonable-endeavours log:** these are informational events that do not move state.
    - `access_attempt_logged`: `{ scheduledFor, method: 'visit' | 'phone' | 'email' | 'letter' | 'text', writtenNoticeGivenAt?, outcome: 'access_gained' | 'no_answer' | 'refused' | 'rescheduled_by_tenant' | 'rescheduled_by_landlord' | 'contractor_no_show', notes }`. The API warns, but does not block, if a visit has less than 24 hours' written notice.
    - `delay_reason_logged`: `{ reason: 'contractor_availability' | 'materials' | 'third_party_approval' | 'access' | 'other', detail, evidenceAttachmentIds[] }`.
    - `tenant_update_sent` (reg 14) and `safety_advice_given` (reg 17), each `{ method, summary }`.
    - `alt_accommodation_offered` gains `{ accepted: boolean, refusedReason?, safetyAdviceGiven: boolean }`.
  - **Tenant side:** on the tenant's case page, add "Things have got worse or someone's health has changed", which posts `material_change_reported`. After a remote investigation, add "Ask for someone to visit in person", which posts `renewed_investigation_requested`.
  - **Staff side:** on `CaseDetailPage`, add an "Access & delays" panel with quick-add forms, and a cycle selector on the deadline panel.
  - Register any new routes in infra and in `local/server.ts`. Add every new event type to `CaseEventType`, `TRANSITIONS` (where it moves state) and `Timeline.tsx` wording.
- **Not in scope:**
  - Appointment booking or contractor scheduling.
  - Automatically deciding that an endeavours defence applies. The product records the evidence; it never says "compliant" when a deadline was missed.
  - SMS sending.
- **Done when:**
  - A `material_change_reported` event on a `summary_sent` case returns it to `reported`, starts a new 10-working-day investigation clock from the event time, and keeps the first cycle's deadlines visible as superseded.
  - A `renewed_investigation_requested` event is rejected unless the latest investigation has `mode: 'remote'`. When accepted, it creates a 10-working-day clock from the request.
  - A case with a missed deadline and at least one `access_attempt_logged` or `delay_reason_logged` dated before the deadline shows "Missed – reasonable-endeavours evidence recorded (N items)". Otherwise it shows "Missed – no endeavours evidence". It never shows "met".
  - An access visit logged with written notice less than 24 hours before the visit shows a warning on the timeline.
  - The tenant can post a material change from their own case page, and cannot post it on another tenant's case (404).
  - All new events verify under `/verify`, and appear in the evidence pack, grouped by cycle.
  - The tests cover all of the above, including a case with three cycles.
- **Size:** L
- **Moat:** this is where the record becomes "proof of reasonable endeavours", the evidence value at the heart of the product. It deepens evidence gravity.
- **Risks / needs a decision:**
  - Reopening closed cases changes the meaning of `closed`. Owner to confirm.
  - Legal review needed on two points: whether a tenant-reported material change should always restart the 10-working-day clock or depend on staff triage (the conservative default is to restart), and the 24-hour-notice wording.
  - The size is large. The build agent may split it into HL-004a (cycles) and HL-004b (endeavours log).

### HL-005: Written summary v2: government template, required contents, and "given" record
- **Status:** deployed (2026-12-27, dev stack ap-southeast-2; template wording, "given" and the exemption test need legal review, DECISIONS.md D15; second investigation cycle needs HL-004)
- **Why:**
  - The regulations prescribe the contents of the written summary [G1 section 7.1]:
    - whether a hazard was found, and what it is
    - the actions, with target timescales to begin and complete them, or the reasons no action is needed
    - how to contact the landlord
  - MHCLG published a template on 30 Nov 2026 [G1 section 7.2].
  - The 3-working-day deadline is met when the summary is **given**, and landlords should "keep a record of when the written summary was given" [G1 section 7.3].
  - No summary is needed if all works are finished within 3 working days, but the tenant must still be told the work is done [G1 section 7].
  - Tenants "did not consistently receive written inspection summaries" [T1].
  - Government estimates 7.3 million extra summaries a year, at £5.72 of staff time each in years 1 and 2 [IA2]: https://www.gov.uk/government/publications/awaabs-law-phase-2-final-stage-impact-assessment
- **For:** landlord staff, tenant
- **Build:**
  - **Template:** a versioned template in `backend/src/notifications/written-summary-template.ts`. It follows the government template's sections:
    1. What we found
    2. Safety steps taken
    3. Staying safe during repairs
    4. Follow-up investigations
    5. Fixing the problem
    6. Stopping the problem coming back
    7. Somewhere else to stay
    8. No further action required
    9. Complaints process, including Housing Ombudsman signposting
  - **AI draft:** update `ai/written-summary.ts` (prompt version bump) to fill the template from the investigation record: HL-003 triage, HL-004 investigation fields, and the clocks. It must:
    - leave `[PLACEHOLDERS]` where data is missing
    - never invent dates
    - keep the existing guardrails: no severity words in AI-generated text; the hazard finding comes from the staff-entered `findings`, never from AI
    - record `modelId`, `promptVersion` and `inputHash` as today
  - **Validation before send:** `summary_sent` is rejected unless:
    - the finding is set
    - either at least one action with target begin and complete dates, or a no-action reason, is present
    - the landlord contact is present
    - no `[PLACEHOLDER]` text remains
  - **Given record:** `summary_sent` payload gains:
    - `givenAt`: may be earlier than entry, with a reason if more than 1 working day earlier
    - `method`: `email`, `post`, `in_person`, `text`, `left_at_home`
    - `givenBy`
    - `contentHash`: SHA-256 of the final text
    - `templateVersion`

    The 3-working-day clock is met by `givenAt`, not by entry time.
  - **Exemption path:** new event `works_completed_notice`, `{ givenAt, method, summary }`. It is allowed only if relevant safety work **and** supplementary preventative work are both recorded as complete within 3 working days of the investigation concluding. It closes the written-summary clock as "not required (all works completed)".
  - **Output:** a printable letter view (HTML print stylesheet). The tenant sees the exact sent text on their case page. Email sending stays as today (SES), and other delivery methods are recorded only.
  - **One per investigation:** each investigation cycle (HL-004) needs its own summary or exemption.
- **Not in scope:**
  - Translation.
  - Sending SMS or post.
  - Easy-read versions. Note them for later.
  - Branding beyond the org name and contact.
- **Done when:**
  - A summary with a leftover `[PLACEHOLDER]`, or with no actions and no no-action reason, cannot be sent (400, no ledger write).
  - A summary given by post on day 3, but logged in the app on day 5, counts as met, and the timeline shows both dates.
  - The `works_completed_notice` is rejected if any required work is still open, and accepted if all works were completed within 3 working days. In that case the written-summary deadline shows "not required".
  - The sent letter's `contentHash` matches a re-hash of the text shown to the tenant, and `/verify` checks it.
  - The AI draft for a fixture case contains section headings 1, 5 and 9, and contains no banned severity words (existing guardrail test).
  - A case with two investigation cycles requires two summaries or exemptions.
  - The tests cover all of the above.
- **Size:** M
- **Moat:** none, table stakes. But it is the most frequent, measurable time saving, and the easiest thing to sell.
- **Risks / needs a decision:**
  - The template wording must be reviewed by the owner or a lawyer before customers use it.
  - Recording "given by post" relies on staff honesty. That is acceptable, because the record shows who claimed it and when.

### HL-006: Move hosting to the UK (eu-west-2) so real customers can use it
- **Status:** deployed (2026-12-30, dev stack eu-west-2 without `allowNonUkRegion`; started empty; Sydney stack being removed; DECISIONS.md D23. Still open: Object Lock mode and retention for prod, SES production access, DPIA wording for EU AI processing)
- **Why:**
  - No real tenant data can be held until the stack runs in London. The current account is locked to Sydney (`docs/BLOCKER-region.md`).
  - Every comparable supplier on G-Cloud states UK, or UK and EEA, data processing [RESEARCH section 4.1].
  - UK GDPR transfer risk applies to health flags.
- **For:** landlord admin, and the owner
- **Build:**
  - The owner creates a standard AWS account with eu-west-2 available (option 1 in BLOCKER-region).
  - The build agent then follows AGENTS.md section 5b: bootstrap, Bedrock use-case form (owner), two-pass first deploy without `allowNonUkRegion`, SES production access request, and Budgets.
  - Run `scripts/verify-bedrock-residency.ts` at deploy, and record the EU destination regions in DECISIONS.
  - Make the Object Lock mode and retention decision for prod (D7).
- **Not in scope:**
  - Migrating Sydney data (fake data only, so discard it).
  - Multi-region.
  - Moving AI inference to the UK only.
- **Done when:**
  - `HousingLedger-prod` is deployed in eu-west-2 with no `allowNonUkRegion`.
  - The residency check passes.
  - A smoke test creates an org, logs a staff case, and verifies it.
  - The Sydney stack is destroyed only after the owner confirms.
- **Size:** S of engineering. Blocked on the owner.
- **Moat:** none, table stakes.
- **Risks / needs a decision:**
  - The owner must open the account and decide retention.
  - Buyers may object to Bedrock EU cross-region inference sending data outside the UK. Decide whether to offer an "AI off" setting per org (cheap) or wait for UK-only inference.

### HL-007: Staff accounts, roles and case ownership
- **Status:** deployed (2026-12-27, dev stack ap-southeast-2; fake data only)
- **Why:**
  - FR-02 (invite staff) is not built.
  - The Ombudsman's takeaway 4 is "own the response through to resolution": ownership failures delayed 27% of cases, and residents had to chase in 40% [O1].
  - Boards and auditors need read-only access.
- **For:** landlord admin, landlord staff, auditor/board (read-only)
- **Build:**
  - `POST /orgs/{orgId}/staff-invites` (admin only), which sends an email invite to the landlord pool.
  - Roles: `admin`, `staff`, `viewer`. `viewer` can read cases and evidence packs only.
  - `case_owner_assigned` ledger event, plus "My cases" and "Unassigned" filters.
  - An owner change after a missed deadline is shown on the timeline.
- **Not in scope:**
  - SSO / Entra ID (later, if buyers ask).
  - Teams and departments.
  - Contractor logins.
- **Done when:**
  - An admin can invite staff and set their role.
  - A viewer gets 403 on every write route (a test per route).
  - Every open case shows its owner.
  - Unassigned cases older than 1 working day are flagged.
  - Org isolation tests cover staff invites.
- **Size:** M
- **Moat:** none, table stakes. Seats add mild switching cost.
- **Risks / needs a decision:** whether to add an email-OTP MFA option, which costs more on Cognito than TOTP (D3).

### HL-008: Evidence pack v2 (PDF plus an independent offline verifier) with a duty-by-duty summary
- **Status:** deployed (2026-12-28, dev stack ap-southeast-2; live pack exported and checked with the offline verifier, tampered copy correctly rejected; publishing the verifier source is an open owner decision, DECISIONS D18)
- **Why:**
  - The defence and Ombudsman investigations depend on records [G1 sections 11 and 13.2]. The Ombudsman could not establish what happened when records were missing or unclear [O1].
  - Today's pack is JSON plus HTML, with no PDF (see the `export-evidence-pack.ts` comment).
  - An offline verifier lets a tenant's solicitor, the Ombudsman or a court check the pack without trusting HousingLedger. That is the only version of "tamper-evident" that is a real differentiator (STRATEGY section 4).
- **For:** landlord staff, tenant, third parties (Ombudsman, solicitors)
- **Build:**
  - A ZIP containing: a PDF timeline, a first page with a duty-by-duty table (each statutory duty: due, done at, met / missed / missed-with-endeavours-evidence / not required), photos and documents, `ledger.json`, and `manifest.json`.
  - PDF rendering in Lambda using a pure-JS library. No headless browser, to respect the cost guardrails.
  - A standalone, open-source verifier: a single static HTML file plus JS shipped inside the ZIP. Run locally, it recomputes the RFC 8785 + SHA-256 chain and the file hashes, and reports pass or fail and the first break.
  - Add an `evidence_pack_exported` event (it exists already) with the pack hash.
- **Not in scope:**
  - Court-bundle formatting.
  - E-signatures.
  - Sharing links to third parties. That could come later, behind a decision.
- **Done when:**
  - A pack exports in under 30 seconds for a case with 10 photos (PRD metric).
  - The offline verifier passes on an untouched pack.
  - The verifier fails, and names the event, when any byte of `ledger.json` or any photo is changed. Tests cover both.
  - The duty table matches the rule engine's output for fixture cases.
- **Size:** M
- **Moat:** turns tamper-evidence into something a third party can use, which is the option-value moat.
- **Risks / needs a decision:** whether to publish the verifier source publicly. Recommended, because trust needs it.

### HL-009: Daily hash anchoring outside the main data store
- **Status:** deployed (2026-12-27, dev stack ap-southeast-2; anchor written and Merkle root independently recomputed; fake data only; no external timestamping authority yet, owner to decide)
- **Why:**
  - The README says that an account admin could rewrite a whole chain. PRD section 8 specified a daily anchor, but it is not built.
  - Without an anchor, "tamper-evident" is weaker than the marketing implies.
- **For:** landlord admin, third parties
- **Build:**
  - A scheduled Lambda computes one Merkle root per org over the latest hash of every case.
  - It writes the root to a separate Object Lock bucket (compliance mode once retention is decided).
  - Optionally, it obtains an RFC 3161 timestamp from an external timestamping authority.
  - The offline verifier (HL-008) checks a case's tail hash against the anchored root.
- **Not in scope:** blockchain.
- **Done when:**
  - Anchors are written daily.
  - Rewriting a whole case chain in DynamoDB is detected by `/verify` and by the offline verifier, using the anchor from before the rewrite (test).
- **Size:** S
- **Moat:** strengthens the neutral-record option.
- **Risks / needs a decision:** whether to use an external timestamping authority, and which one. There may be a cost and a dependency.

### HL-010: Compliance report for the board, the Regulator and Ombudsman responses
- **Status:** parked (2026-12-29, owner): build only after someone in housing confirms what a board wants to see
- **Why:**
  - Boards and executives need assurance. The Ombudsman's report gives "landlord executives a clear steer as to where to seek assurance" and lists the obligation failures it checks [O1].
  - The Regulator grades councils harshly on Safety and Quality (43 C3 and 8 C4) [R1].
  - FR-18 (org CSV export) is not built.
- **For:** landlord admin, board/auditor (viewer)
- **Build:**
  - `GET /orgs/{orgId}/compliance-report?from&to` returns, by hazard category and by duty, met / missed / missed-with-endeavours / open-at-risk, together with written summaries given on time and material changes handled.
  - A CSV download and a printable page.
  - The rows mirror the Ombudsman's obligation-failure categories [O1 p.22].
- **Not in scope:**
  - Benchmarking against other landlords (rejected, see STRATEGY section 4).
  - TSM return generation (definitions differ [IA2]).
- **Done when:** the figures for a fixture org of 20 cases match hand-computed totals, the CSV opens in Excel, and viewers can see the report.
- **Size:** M
- **Moat:** none, table stakes for selling to directors.
- **Risks / needs a decision:** none.

### HL-011: Link complaints to cases and prompt an Awaab's Law reassessment
- **Status:** built (2026-12-28; not deployed this run, `cdk diff` only; reassessment prompt reuses HL-015's reclassify and ordinary case notes rather than a new HL-003-shaped form, DECISIONS.md D19)
- **Why:**
  - In 82% of cases with unmet obligations, complaint responses did not mention Awaab's Law, or mentioned it without analysis. Takeaway 5 is "use complaints to reassess" [O1].
  - The Complaint Handling Code has been statutory since April 2024 [O4].
- **For:** landlord staff (complaints team)
- **Build:**
  - A `complaint_linked` event `{ stage: 1 | 2 | 'ombudsman', reference, receivedAt }`.
  - Linking a complaint prompts the staff user to record a reassessment (a short HL-003 triage) or to raise a material change.
  - The evidence pack includes the complaint references.
- **Not in scope:** a complaints module, or complaint timescale clocks.
- **Done when:** linking a complaint shows the reassessment prompt, the reassessment is recorded in the ledger, and the pack includes the complaint references.
- **Size:** S
- **Moat:** none.
- **Risks / needs a decision:** none.

### HL-012: Rule library page and change notes (keep the rules visibly current)
- **Status:** dropped (2026-12-29, owner): officers do not need a rule library page
- **Why:**
  - The law changed on 30 Nov 2026. Phase 3 is due in 2027. Private renting and licences are under consultation until 31 Dec 2026 [G1, G3, G4].
  - Landlords waited for final guidance before changing systems [T1].
  - Visible, sourced, fast rule updates are part of the moat (STRATEGY section 4).
- **For:** landlord staff, prospects (public page)
- **Build:**
  - A public page `/rules` listing each rule set version, its effective date, each rule's duration and unit, and its source link (from HL-001's `source_url`).
  - An in-app banner when a new rule set takes effect.
  - A "What changed" note per version.
- **Not in scope:** writing Phase 3 rules before the final regulations.
- **Done when:** the page renders every rule in every rule set from code (not hand-written), with working source links, and a test fails if a statutory rule has no source.
- **Size:** S
- **Moat:** supports the "rules kept current" moat, and doubles as marketing.
- **Risks / needs a decision:** a public page invites scrutiny of the rules, so complete the legal review (HL-001) first.

### HL-013: Bulk onboarding (properties CSV, open cases CSV, tenant invite letters)
- **Status:** proposed
- **Why:**
  - Self-serve, set-up-in-a-day is the wedge against £28,000 to £37,000 implementations [RESEARCH section 4.1].
  - A pilot landlord will have open cases already in flight.
- **For:** landlord admin
- **Build:**
  - A CSV upload UI for properties. The backend bulk path exists in `add-property.ts`.
  - A CSV import of open cases, each becoming a `case_opened` (HL-002) with channel `other` and the original awareness date.
  - A printable invite-letter sheet per property (QR code and code).
- **Not in scope:** live HMS integration.
- **Done when:**
  - 1,000 properties import with row-level errors reported.
  - 50 open cases import with the correct clocks.
  - The invite sheet prints on A4.
- **Size:** S
- **Moat:** none. It lowers the cost of trying the product.
- **Risks / needs a decision:** imported cases have backdated awareness. Label them "imported" on the timeline.

### HL-014: Retire unlinked mode (Flow F)
- **Status:** proposed
- **Why:**
  - It makes HousingLedger the data controller for vulnerable tenants' health data when no landlord is a customer (PRD section 10). It works against the paying customer.
  - It does not match the chosen buyer (STRATEGY section 6).
- **For:** owner, tenant
- **Build:**
  - Remove the unlinked option from `TenantStartPage` and the report wizard.
  - `POST /cases` rejects `unlinkedRepairsEmail` with 400.
  - Keep the data-model fields for old records.
  - Update the README features list.
- **Not in scope:** deleting historical (fake) unlinked cases.
- **Done when:** no UI path creates an unlinked case, and the API rejects one (test).
- **Size:** S
- **Moat:** none. This narrows focus.
- **Risks / needs a decision:** the owner confirms the cut.

### HL-015: Correct a mistaken classification (reclassify, with reason)
- **Status:** deployed
- **Why:** Found in owner testing (25 Dec 2026): a case marked "Not significant" by mistake can't be corrected, because the ledger is append-only and the state machine has no route out of `normal_repair`. Real staff will misclick or learn new facts. The Ombudsman expects landlords to reassess when new information arrives, and an uncorrectable record is worse evidence than a corrected one.
- **For:** landlord staff, landlord admin
- **Build:**
  - New event `reclassified` with payload `{ from, to, reason }`. `reason` is required (at least 10 characters). Allowed from `triaged` and `normal_repair` before investigation is logged.
  - The state machine moves the case to the state the new classification implies (`triaged` or `normal_repair`).
  - The deadline clock recomputes: reclassifying to significant or emergency restarts the duties from the **original awareness time**, not from the correction, so a mistake can't buy the landlord extra time. Flag it on the case if a duty is already overdue as a result.
  - UI: a "Change classification" link on the staff case page opens a form with the new classification and a required reason. The timeline shows "Reclassified from X to Y" with the reason, visible to staff and tenant.
- **Not in scope:** editing or deleting the original `classified` event (never allowed); reclassifying after investigation (that's HL-004's renewed investigation).
- **Done when:**
  - A `normal_repair` case can be reclassified to significant, with a reason, and the 10-working-day investigation clock reappears, counted from the original report time.
  - A reclassification without a reason is rejected by the API (400).
  - The original classification and the correction both stay in the ledger, and `/verify` still passes.
  - Tenants cannot reclassify (400).
- **Size:** S
- **Moat:** small. It strengthens the "complete, honest record" story: corrections are visible, never silent.
- **Risks / needs a decision:** confirm with the legal review that clocks restart from original awareness after a correction.

### HL-016: New-report email to the landlord's repairs inbox
- **Status:** deployed
- **Why:** Found in owner testing (25 Dec 2026): a landlord got no notification when a tenant reported a hazard, so staff only see it if they happen to open the dashboard. The Awaab's Law clock starts at the report, so a missed report eats into a 24-hour emergency deadline. The spec (FR-11) promised receipt emails; the templates exist in `backend/src/notifications/email-templates.ts`, but nothing sends a new-report email to staff, and SES has no verified sender yet.
- **For:** landlord staff, tenant (receipt)
- **Build:**
  - On `submitted`, email the org's `repairs_email` with the case reference, hazard, whether it's an emergency, the first deadline, and a link to the case. Emergency reports get "EMERGENCY" first in the subject.
  - Send the tenant a receipt with the case reference (FR-11).
  - Email failure must never block the report. Write `email_delivered` or `email_failed` to the ledger with the SES message ID.
  - Infra: SES sender identity for the configured sender address; document the SES sandbox (recipients must be verified until production access is granted) in README and AGENTS.md.
  - Check the deadline warning emails (50%/80%/breach) actually reach the repairs inbox too, not only per-user staff emails.
- **Not in scope:** SMS, Teams/Slack, a full notification-preferences screen.
- **Done when:**
  - Submitting a report sends one email to the org's repairs inbox within a minute (checked in the SES sandbox with a verified address).
  - Emergency reports are marked in the subject.
  - With SES failing, the report is still accepted and `email_failed` is in the ledger.
- **Size:** S
- **Moat:** none, table stakes.
- **Risks / needs a decision:** the owner verifies the sender email in SES (one click in an email) and, before real customers, requests SES production access.

### HL-017: Staff screen to add properties and invite tenants
- **Status:** deployed
- **Why:** Found in owner testing (25 Dec 2026): there is no screen to add a property or create a tenant invite code. The API supports both, but testing needed code pasted into the browser console. No landlord can onboard a single tenant without it. HL-013 (bulk CSV import) is the larger version; this is the minimum.
- **For:** landlord admin, landlord staff
- **Build:** a "Properties" page reachable from the dashboard: list properties, "Add property" form (address lines, postcode, unit ref), and per property "Create invite" showing the code (with copy button), uses left and expiry, plus "Revoke". Uses the existing `POST /orgs/{orgId}/properties` and `/invites` routes; add `GET /orgs/{orgId}/properties` (list) if missing.
- **Not in scope:** CSV import and letter printing (HL-013).
- **Done when:** a landlord can add a property and hand a tenant a working invite code without the browser console.
- **Size:** S
- **Moat:** none, table stakes.
- **Risks / needs a decision:** none.
