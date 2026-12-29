/**
 * The case state machine.
 *
 * PRD section 8 "Case states" table, and FR-08 / AC-15: "Illegal transition
 * (for example, reported straight to closed) -> API rejects it; no ledger
 * event is written."
 *
 * Design: event types fall into two groups.
 *   - TRANSITION events (submitted, classified, investigation_logged, ...):
 *     each must match a row in TRANSITIONS for the case's CURRENT state, or
 *     the whole append is rejected before any ledger write happens.
 *   - Everything else (comments, attachments, AI outputs, notifications,
 *     invites, etc.) is informational: always permitted from any state,
 *     and does not move the state machine.
 *
 * Pure and synchronous — the ledger-append service (db/case-store.ts) calls
 * this BEFORE attempting the DynamoDB conditional write, so an illegal
 * transition never reaches storage.
 */

import type { CaseEventType, CaseState } from '../domain/types.js';

export interface TransitionRule {
  readonly from: CaseState;
  readonly event: CaseEventType;
  /** Inspects the event payload to decide the destination state, or returns undefined to reject (payload didn't match any known outcome for this rule). Most rules ignore the payload and return a fixed state. */
  readonly resolve: (payload: Readonly<Record<string, unknown>>) => CaseState | undefined;
}

const fixed = (to: CaseState) => () => to;

export const TRANSITIONS: readonly TransitionRule[] = [
  { from: 'draft', event: 'submitted', resolve: fixed('reported') },
  // HL-002: staff logged a report that reached the landlord another way.
  { from: 'draft', event: 'case_opened', resolve: fixed('reported') },

  {
    from: 'reported',
    event: 'classified',
    resolve: (payload) => {
      const classification = payload['classification'];
      if (classification === 'emergency' || classification === 'significant') return 'triaged';
      if (classification === 'not_significant') return 'normal_repair';
      return undefined; // missing/invalid classification value: reject
    },
  },

  // HL-015: correct a mistaken classification before investigation is
  // logged. The new classification decides the state; the handler checks the
  // reason and works out `from` from the log (state-machine/reclassify.ts).
  ...(['triaged', 'normal_repair'] as const).map(
    (from): TransitionRule => ({
      from,
      event: 'reclassified',
      resolve: (payload) => {
        const to = payload['to'];
        if (to === 'emergency' || to === 'significant') return 'triaged';
        if (to === 'not_significant') return 'normal_repair';
        return undefined;
      },
    }),
  ),

  { from: 'triaged', event: 'investigation_logged', resolve: fixed('investigated') },
  { from: 'investigated', event: 'summary_sent', resolve: fixed('summary_sent') },
  // HL-005: a summary can still be given after the home was made safe
  // straight from `investigated` (e.g. the works were not all finished
  // within 3 working days after all). The case stays where it is.
  { from: 'made_safe', event: 'summary_sent', resolve: fixed('made_safe') },
  { from: 'resolved', event: 'summary_sent', resolve: fixed('resolved') },

  { from: 'summary_sent', event: 'made_safe', resolve: fixed('made_safe') },
  { from: 'summary_sent', event: 'alt_accommodation_offered', resolve: fixed('made_safe') },

  // HL-001: summary_sent is no longer the only way to made_safe. When no
  // written summary is needed (all works done within 3 working days, [G1]
  // section 7), the case goes straight from investigated to made_safe, and
  // the payload must say so.
  // HL-005: under rule set awaab-phase2-2026-11-30-r2 this flag no longer
  // waives anything; it only says "made safe before the summary". The
  // summary duty ends with a summary_sent or a validated
  // works_completed_notice (handlers/add-case-event.ts).
  {
    from: 'investigated',
    event: 'made_safe',
    resolve: (payload) => (payload['summary_exempt'] === true ? 'made_safe' : undefined),
  },

  // HL-001: spw_completed is the Phase 2 name; further_works_done is kept as
  // its alias so old cases still move. spw_begun and spw_steps_taken are
  // informational (not listed here): they can be recorded from any state,
  // because the 5-working-day "begin" duty runs alongside make-safe.
  { from: 'made_safe', event: 'further_works_done', resolve: fixed('resolved') },
  { from: 'made_safe', event: 'spw_completed', resolve: fixed('resolved') },

  { from: 'resolved', event: 'tenant_confirmed', resolve: fixed('closed') },
  // "no response for 10 working days" is a time-based auto-transition fired
  // by the scheduler (handlers/deadline-scheduler-tick.ts), which appends an
  // `auto_closed` system event — it goes through this exact same rule, not a
  // special code path, so it is equally subject to illegal-transition checks.
  { from: 'resolved', event: 'auto_closed', resolve: fixed('closed') },

  { from: 'resolved', event: 'tenant_disputed', resolve: fixed('disputed') },
  { from: 'closed', event: 'tenant_disputed', resolve: fixed('disputed') },

  { from: 'disputed', event: 'staff_responded', resolve: fixed('resolved') },
];

/** The set of event types that participate in state transitions at all. Anything not in this set is an informational event, always legal, state-preserving. */
export const TRANSITION_EVENT_TYPES: ReadonlySet<CaseEventType> = new Set(
  TRANSITIONS.map((rule) => rule.event),
);

export type TransitionResult =
  | { readonly ok: true; readonly nextState: CaseState; readonly isTransition: boolean }
  | { readonly ok: false; readonly reason: string };

/**
 * Applies one event to a case currently in `currentState`. Returns the next
 * state (or a rejection reason) without touching any storage — this is the
 * single gate AC-15 and FR-08 require, called before any ledger write.
 */
export function applyEvent(
  currentState: CaseState,
  eventType: CaseEventType,
  payload: Readonly<Record<string, unknown>>,
): TransitionResult {
  if (!TRANSITION_EVENT_TYPES.has(eventType)) {
    // Informational event: always legal, never changes state.
    return { ok: true, nextState: currentState, isTransition: false };
  }

  const candidates = TRANSITIONS.filter((rule) => rule.from === currentState && rule.event === eventType);
  if (candidates.length === 0) {
    return {
      ok: false,
      reason: `event "${eventType}" is not a legal transition from state "${currentState}"`,
    };
  }

  for (const rule of candidates) {
    const nextState = rule.resolve(payload);
    if (nextState !== undefined) {
      return { ok: true, nextState, isTransition: true };
    }
  }

  return {
    ok: false,
    reason: `event "${eventType}" is a recognised transition from "${currentState}" but its payload did not resolve to a valid outcome`,
  };
}

/** States from which a case is considered "open" for dashboard/GSI purposes (PRD access pattern 1: "Open cases for an organisation"). Everything except the fully terminal `closed` state. */
export const OPEN_STATES: ReadonlySet<CaseState> = new Set<CaseState>([
  'draft',
  'reported',
  'triaged',
  'normal_repair',
  'investigated',
  'summary_sent',
  'made_safe',
  'resolved',
  'disputed',
]);

export function isOpenState(state: CaseState): boolean {
  return OPEN_STATES.has(state);
}
