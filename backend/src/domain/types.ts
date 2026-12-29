/**
 * Shared domain types. No AWS SDK imports here — this module (and everything
 * under clock/, ledger/, state-machine/) must stay pure and dependency-free so
 * it can be unit tested with zero AWS setup, per PRD section 12.
 */

// ---------------------------------------------------------------------------
// Hazards (PRD section 3: in scope for the MVP)
// ---------------------------------------------------------------------------

/**
 * LEGACY hazard values (Phase 1 era, before HL-001). Still readable on old
 * cases and old ledger events, never written for new cases. New cases record
 * a {@link HazardCategory} plus a separate "reported as emergency" flag.
 */
export type HazardType =
  | 'damp_mould'
  | 'gas_smell'
  | 'electrical_danger'
  | 'no_heating_hot_water'
  | 'water_leak'
  | 'structural_danger'
  | 'other_emergency';

/** Phase 1 view: everything except damp_mould was an "other emergency". Kept for old cases. */
export const EMERGENCY_HAZARDS: ReadonlySet<HazardType> = new Set([
  'gas_smell',
  'electrical_danger',
  'no_heating_hot_water',
  'water_leak',
  'structural_danger',
  'other_emergency',
]);

export function isEmergencyHazard(hazard: HazardType): boolean {
  return EMERGENCY_HAZARDS.has(hazard);
}

/**
 * HL-001: WHAT the hazard is (Awaab's Law Phase 2 hazard list, [G1] section
 * 4.1), kept separate from HOW urgent it is (classification / the tenant's
 * "I think this is an emergency" flag).
 */
export type HazardCategory =
  | 'damp_mould'
  | 'excess_cold'
  | 'excess_heat'
  | 'falls'
  | 'structural_collapse'
  | 'fire_explosion'
  | 'electrical'
  | 'domestic_hygiene'
  /** Emergency-only: HHSRS hazards not (yet) covered for "significant". */
  | 'other_hhsrs';

export const HAZARD_CATEGORIES: readonly HazardCategory[] = [
  'damp_mould',
  'excess_cold',
  'excess_heat',
  'falls',
  'structural_collapse',
  'fire_explosion',
  'electrical',
  'domestic_hygiene',
  'other_hhsrs',
];

/** The 8 categories the Phase 2 "significant hazard" duties cover ([G1] section 4.1). */
export const SIGNIFICANT_HAZARD_CATEGORIES: readonly HazardCategory[] = HAZARD_CATEGORIES.filter(
  (c) => c !== 'other_hhsrs',
);

export function isHazardCategory(value: unknown): value is HazardCategory {
  return typeof value === 'string' && (HAZARD_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Old-to-new mapping, owner-approved 2026-12-24 (DECISIONS.md D11). Still
 * needs legal confirmation before real customers rely on it.
 */
export const LEGACY_HAZARD_TO_CATEGORY: Readonly<Record<HazardType, HazardCategory>> = {
  damp_mould: 'damp_mould',
  gas_smell: 'fire_explosion',
  electrical_danger: 'electrical',
  no_heating_hot_water: 'excess_cold',
  water_leak: 'damp_mould',
  structural_danger: 'structural_collapse',
  other_emergency: 'other_hhsrs',
};

/** Plain-English staff-facing names for each category. */
export const HAZARD_CATEGORY_LABELS: Readonly<Record<HazardCategory, string>> = {
  damp_mould: 'Damp and mould',
  excess_cold: 'Excess cold',
  excess_heat: 'Excess heat',
  falls: 'Falls',
  structural_collapse: 'Structural collapse',
  fire_explosion: 'Fire or explosion',
  electrical: 'Electrical hazard',
  domestic_hygiene: 'Domestic hygiene, pests or refuse',
  other_hhsrs: 'Other hazard (emergency only)',
};

/** Original wording for old cases' legacy values. */
export const LEGACY_HAZARD_LABELS: Readonly<Record<HazardType, string>> = {
  damp_mould: 'Damp and mould',
  gas_smell: 'Gas smell',
  electrical_danger: 'Electrical danger',
  no_heating_hot_water: 'No heating or hot water',
  water_leak: 'Water leak',
  structural_danger: 'Structural danger',
  other_emergency: 'Other emergency',
};

/** Label for a case in letters: old cases keep their original wording; HL-001 cases use the category name. */
export function caseHazardLabel(legacy: HazardType | undefined, category: unknown): string {
  if (legacy) return LEGACY_HAZARD_LABELS[legacy] ?? legacy;
  const c = hazardCategoryOf(category, undefined);
  return c ? HAZARD_CATEGORY_LABELS[c] : 'Hazard';
}

/** "HL-1A2B3C4D": the short case reference used in letters and emails. */
export function caseRefOf(caseId: string): string {
  return `HL-${caseId.slice(0, 8).toUpperCase()}`;
}

/** The category of a case or event: the recorded category if present, otherwise mapped from the legacy hazard type. */
export function hazardCategoryOf(category: unknown, legacyHazard: unknown): HazardCategory | undefined {
  if (isHazardCategory(category)) return category;
  if (typeof legacyHazard === 'string' && legacyHazard in LEGACY_HAZARD_TO_CATEGORY) {
    return LEGACY_HAZARD_TO_CATEGORY[legacyHazard as HazardType];
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// HL-002: how the landlord became aware, for staff-logged reports
// ---------------------------------------------------------------------------

/** The route a report reached the landlord by ([G1] section 4: awareness through any route). */
export type ReportChannel =
  | 'phone'
  | 'email'
  | 'letter'
  | 'in_person_staff'
  | 'contractor'
  | 'third_party_rep'
  | 'letter_of_claim'
  | 'ombudsman_or_regulator'
  | 'other';

export const REPORT_CHANNELS: readonly ReportChannel[] = [
  'phone',
  'email',
  'letter',
  'in_person_staff',
  'contractor',
  'third_party_rep',
  'letter_of_claim',
  'ombudsman_or_regulator',
  'other',
];

export function isReportChannel(value: unknown): value is ReportChannel {
  return typeof value === 'string' && (REPORT_CHANNELS as readonly string[]).includes(value);
}

/** Who told the landlord. A role only: no names (see DECISIONS.md D14). */
export type ReporterRole =
  | 'tenant'
  | 'household_member'
  | 'staff'
  | 'contractor'
  | 'representative'
  | 'solicitor'
  | 'regulator'
  | 'other';

export const REPORTER_ROLES: readonly ReporterRole[] = [
  'tenant',
  'household_member',
  'staff',
  'contractor',
  'representative',
  'solicitor',
  'regulator',
  'other',
];

export function isReporterRole(value: unknown): value is ReporterRole {
  return typeof value === 'string' && (REPORTER_ROLES as readonly string[]).includes(value);
}

/**
 * The event that opened the case: `submitted` (tenant app) or `case_opened`
 * (staff-logged, HL-002). The first one in the log wins.
 */
export const OPENING_EVENT_TYPES: ReadonlySet<CaseEventType> = new Set<CaseEventType>(['submitted', 'case_opened']);

/**
 * The instant the landlord became aware, which every `awareness` clock
 * counts from. For `submitted` it is the event time; for `case_opened` it is
 * the staff-entered `awarenessAt` in the payload (the event time is when it
 * was logged, which can be later).
 */
/**
 * When an event counts as having happened for the clock. A written summary
 * (or works-completed notice) counts when it was GIVEN, not when it was
 * logged ([G1] section 7.3), so `payload.givenAt` wins when present.
 */
export function effectiveAtOf(event: { readonly event_type: CaseEventType; readonly at: string; readonly payload: Readonly<Record<string, unknown>> }): string {
  if (event.event_type === 'summary_sent' || event.event_type === 'works_completed_notice') {
    const g = event.payload['givenAt'];
    if (typeof g === 'string' && !Number.isNaN(Date.parse(g))) return g;
  }
  return event.at;
}

/** The first opening event in the log (by seq), if any. */
export function openingEventOf<E extends { readonly seq: number; readonly event_type: CaseEventType }>(events: readonly E[]): E | undefined {
  return [...events].sort((a, b) => a.seq - b.seq).find((e) => OPENING_EVENT_TYPES.has(e.event_type));
}

export function awarenessAtOf(event: { readonly event_type: CaseEventType; readonly at: string; readonly payload: Readonly<Record<string, unknown>> }): string {
  if (event.event_type === 'case_opened') {
    const a = event.payload['awarenessAt'];
    if (typeof a === 'string' && !Number.isNaN(Date.parse(a))) return a;
  }
  return event.at;
}

// ---------------------------------------------------------------------------
// Case classification (PRD Flow D step 2 / section 6)
// ---------------------------------------------------------------------------

export type CaseClassification = 'emergency' | 'significant' | 'not_significant';

// ---------------------------------------------------------------------------
// Case state machine (PRD section 8 "Case states" table)
// ---------------------------------------------------------------------------

export type CaseState =
  | 'draft'
  | 'reported'
  | 'triaged'
  | 'normal_repair'
  | 'investigated'
  | 'summary_sent'
  | 'made_safe'
  | 'resolved'
  | 'closed'
  | 'disputed';

// ---------------------------------------------------------------------------
// Ledger event types. One union covers every event the state machine,
// clock and messaging features can write — kept in one place so the ledger's
// append function and the state machine's transition table reference the
// exact same vocabulary and can't drift apart.
// ---------------------------------------------------------------------------

export type CaseEventType =
  | 'draft_saved'
  | 'submitted'
  | 'case_opened' // HL-002: staff logged a report from another channel
  | 'classified'
  | 'reclassified'
  | 'investigation_logged'
  | 'summary_sent'
  | 'works_completed_notice' // HL-005: no written summary needed (all works done within 3 working days); tenant told
  | 'made_safe'
  | 'alt_accommodation_offered'
  | 'further_works_done' // legacy alias of spw_completed, kept for old cases
  | 'spw_begun'
  | 'spw_steps_taken'
  | 'spw_completed'
  | 'tenant_confirmed'
  | 'tenant_disputed'
  | 'staff_responded'
  | 'auto_closed'
  | 'comment_added'
  | 'attachment_added'
  | 'ai_photo_check_completed'
  | 'ai_skipped'
  | 'ai_report_summary_completed'
  | 'ai_summary_drafted'
  | 'deadline_breached'
  | 'deadline_warning_sent'
  | 'email_delivered'
  | 'email_failed'
  | 'escalation_pack_generated'
  | 'evidence_pack_exported'
  | 'invite_created'
  | 'invite_revoked'
  | 'invite_redeemed'
  | 'tenant_linked' // HL-002: a tenant account was linked to a staff-logged case
  | 'organisation_created'
  | 'property_added'
  | 'staff_invited'
  | 'case_owner_assigned' // HL-007: a staff member was made the case's owner
  | 'complaint_linked'; // HL-011: a complaint reference linked to this case

/**
 * The actor role recorded against every ledger event, per PRD section 8
 * (`actor_role`). `system` covers scheduler-fired and automated events
 * (deadline_breached, auto_closed, ai_* outputs) that have no human actor.
 */
export type ActorRole = 'tenant' | 'landlord_admin' | 'landlord_staff' | 'landlord_viewer' | 'system';

/**
 * A ledger event BEFORE its hash is computed — i.e. everything that goes
 * into the RFC 8785 canonical-JSON input for `hash_chain.computeEventHash`.
 * Deliberately excludes `prev_hash` and `hash` themselves: those are the
 * ledger module's job to attach, never the caller's.
 */
export interface CaseEventInput {
  readonly case_id: string;
  readonly seq: number;
  readonly event_type: CaseEventType;
  readonly actor_id: string;
  readonly actor_role: ActorRole;
  /** ISO-8601 UTC instant, e.g. "2026-11-13T09:30:00.000Z". */
  readonly at: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** A fully persisted ledger event, including its chain-linking hashes. */
export interface CaseEvent extends CaseEventInput {
  readonly prev_hash: string;
  readonly hash: string;
}

// ---------------------------------------------------------------------------
// Compliance clock types (PRD section 6)
// ---------------------------------------------------------------------------

/**
 * `calendar_days`: N calendar days after the start instant's London date
 * ("day 0"), ending 23:59:59 Europe/London on day N.
 */
export type DeadlineUnit = 'calendar_hours' | 'working_days' | 'calendar_days';

/** `not_required` (HL-005): the duty fell away, e.g. no written summary needed because all works were completed in time. */
export type DeadlineStatus = 'open' | 'met' | 'breached' | 'not_required';

/** One row from the RuleSet's `rules` array — versioned, data-driven, never hardcoded in logic. */
export interface Rule {
  readonly rule_id: string;
  readonly description: string;
  /** Which event type starts this rule's clock. */
  readonly starts_on_event: CaseEventType | 'awareness';
  /** If set, the rule only applies once this event is in the log (its clock still counts from `starts_on_event`). */
  readonly onlyIfEvent?: CaseEventType;
  /** If this event is in the log with `payload[payloadFlag] === true`, the duty does not apply (e.g. written-summary exemption, HL-005). */
  readonly waivedBy?: { readonly event: CaseEventType; readonly payloadFlag: string };
  readonly duration: number;
  readonly unit: DeadlineUnit;
  /** Phase 1 style: only these legacy hazards (a new-style case matches on its category). Absent = any hazard in scope. */
  readonly appliesToHazards?: readonly HazardType[];
  /** Phase 2 style: only these hazard categories. Absent = any category in scope. */
  readonly appliesToCategories?: readonly HazardCategory[];
  /** Only these classifications trigger this rule (e.g. "significant" for the 10-working-day investigation clock). */
  readonly appliesToClassifications?: readonly CaseClassification[];
  /** The rule stops applying once the case is classified as one of these (e.g. the 10-working-day investigate clock once a case is an emergency, which has its own 24-hour clock). */
  readonly notForClassifications?: readonly CaseClassification[];
  /**
   * HL-005: one deadline per occurrence of `starts_on_event` (e.g. a written
   * summary after EACH investigation, [G1] section 7). A completing event
   * belongs to the cycle named by its `payload.investigationSeq`, or else to
   * the cycle it falls in. The first cycle keeps the plain rule_id; later
   * ones are `<rule_id>__<seq>` (seq of the start event; `__` keeps it safe for schedule names).
   */
  readonly perCycle?: boolean;
  /** HL-005: this event completes the rule as `not_required` (e.g. `works_completed_notice`). */
  readonly notRequiredByEvent?: CaseEventType;
  /** If true, this is a product-level target (e.g. "triage within 1 working day"), not a legal Awaab's Law deadline — must be labelled as such wherever shown (PRD section 6). */
  readonly isProductTarget?: boolean;
  /** The event type(s) whose presence in the log marks this rule as satisfied ("met"), stopping its clock. With several, the earliest counts. */
  readonly completedByEvent: CaseEventType | readonly CaseEventType[];
  /** Where the duty comes from, e.g. the [G1] guidance URL. Required for every statutory Phase 2 rule (tested). */
  readonly source_url?: string;
  /** Section of the source, e.g. "8.2". */
  readonly source_section?: string;
  /** True where our reading of the law still needs legal confirmation before real customers rely on it. */
  readonly needsLegalConfirmation?: boolean;
}

export interface RuleSet {
  readonly version: string;
  /** ISO date; the rule set applies when the landlord becomes aware on or after 00:00 Europe/London that day. */
  readonly effective_from: string;
  readonly rules: readonly Rule[];
  /**
   * If set, a case classified "significant" whose category is NOT listed gets
   * no statutory clocks (e.g. `other_hhsrs` is emergency-only in Phase 2).
   * Absent = no such restriction (Phase 1).
   */
  readonly significantCategories?: readonly HazardCategory[];
}

/** One computed, derived deadline — PRD section 8: "Deadline (derived, cached)". Never the sole source of truth; always recomputable from the event log (PRD section 6, Implementation). */
export interface Deadline {
  readonly case_id: string;
  readonly rule_id: string;
  readonly description: string;
  /** ISO-8601 UTC instant the deadline falls due. */
  readonly due_at: string;
  readonly status: DeadlineStatus;
  readonly isProductTarget: boolean;
  /** The event (by seq) that started this rule's clock, for traceability. */
  readonly startedBySeq: number;
  /** ISO-8601 UTC instant the clock started (for `awareness` rules on a staff-logged case, the awareness time, not the entry time). */
  readonly startedAt: string;
  /** HL-008: when the duty was done (the earliest completing event's effective time), if it was. Absent while open, when never done, and for `not_required`. */
  readonly completed_at?: string;
  readonly source_url?: string;
  readonly source_section?: string;
  readonly needsLegalConfirmation?: boolean;
}
