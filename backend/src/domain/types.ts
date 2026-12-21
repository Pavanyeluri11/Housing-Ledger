/**
 * Shared domain types. No AWS SDK imports here — this module (and everything
 * under clock/, ledger/, state-machine/) must stay pure and dependency-free so
 * it can be unit tested with zero AWS setup, per PRD section 12.
 */

// ---------------------------------------------------------------------------
// Hazards (PRD section 3: in scope for the MVP)
// ---------------------------------------------------------------------------

export type HazardType =
  | 'damp_mould'
  | 'gas_smell'
  | 'electrical_danger'
  | 'no_heating_hot_water'
  | 'water_leak'
  | 'structural_danger'
  | 'other_emergency';

/** PRD Flow C step 1: everything except damp_mould is an "other emergency". */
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
  | 'classified'
  | 'investigation_logged'
  | 'summary_sent'
  | 'made_safe'
  | 'alt_accommodation_offered'
  | 'further_works_done'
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
  | 'escalation_pack_generated'
  | 'evidence_pack_exported'
  | 'invite_created'
  | 'invite_revoked'
  | 'invite_redeemed'
  | 'organisation_created'
  | 'property_added'
  | 'staff_invited';

/**
 * The actor role recorded against every ledger event, per PRD section 8
 * (`actor_role`). `system` covers scheduler-fired and automated events
 * (deadline_breached, auto_closed, ai_* outputs) that have no human actor.
 */
export type ActorRole = 'tenant' | 'landlord_admin' | 'landlord_staff' | 'system';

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

export type DeadlineUnit = 'calendar_hours' | 'working_days';

export type DeadlineStatus = 'open' | 'met' | 'breached';

/** One row from the RuleSet's `rules` array — versioned, data-driven, never hardcoded in logic. */
export interface Rule {
  readonly rule_id: string;
  readonly description: string;
  /** Which event type starts this rule's clock. */
  readonly starts_on_event: CaseEventType | 'awareness';
  readonly duration: number;
  readonly unit: DeadlineUnit;
  /** Only hazards this rule applies to; absent/undefined = applies to any hazard already in scope for the rule set. */
  readonly appliesToHazards?: readonly HazardType[];
  /** Only these classifications trigger this rule (e.g. "significant" for the 10-working-day investigation clock). */
  readonly appliesToClassifications?: readonly CaseClassification[];
  /** If true, this is a product-level target (e.g. "triage within 1 working day"), not a legal Awaab's Law deadline — must be labelled as such wherever shown (PRD section 6). */
  readonly isProductTarget?: boolean;
  /** The event type whose presence in the log marks this rule as satisfied ("met"), stopping its clock. */
  readonly completedByEvent: CaseEventType;
}

export interface RuleSet {
  readonly version: string;
  readonly effective_from: string;
  readonly rules: readonly Rule[];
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
}
