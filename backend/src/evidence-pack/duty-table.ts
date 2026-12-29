/**
 * HL-008: the evidence pack's duty-by-duty table. Pure.
 *
 * Every row comes straight from the rule engine's output
 * (`computeDeadlines`, passed in as `deadlines`); nothing is recomputed
 * here. This module only labels each statutory duty's status for a reader.
 *
 * Outcomes:
 * - `met`: done on or before the due time.
 * - `missed`: done late, or not done and now overdue.
 * - `missed_with_endeavours_evidence`: reserved. It needs HL-004's
 *   reasonable-endeavours log, which is not built, so no row gets this
 *   outcome yet. Missed duties show as `missed`, and the table carries
 *   `ENDEAVOURS_NOTE` (DECISIONS.md D18). No endeavours rule is invented here.
 * - `not_required`: the duty fell away (e.g. works completed in time, HL-005).
 * - `open`: not done and not yet due at export time.
 *
 * Product targets (`isProductTarget`) are not legal duties and are left out
 * of the table (spec section 6: never call them a legal deadline).
 */
import type { Deadline } from '../domain/types.js';

export type DutyOutcome = 'met' | 'missed' | 'missed_with_endeavours_evidence' | 'not_required' | 'open';

export interface DutyRow {
  readonly ruleId: string;
  readonly duty: string;
  /** ISO-8601 UTC. */
  readonly dueAt: string;
  /** ISO-8601 UTC, when the duty was done; absent if it wasn't (or isn't needed). */
  readonly doneAt?: string;
  readonly outcome: DutyOutcome;
  /** The rule engine's own status, kept verbatim so a reader can check the mapping. */
  readonly engineStatus: Deadline['status'];
  readonly startedBySeq: number;
  readonly sourceUrl?: string;
  readonly sourceSection?: string;
  readonly needsLegalConfirmation?: boolean;
}

export const ENDEAVOURS_NOTE =
  '"Missed with endeavours evidence" needs the reasonable-endeavours log (roadmap HL-004), which is not built yet. ' +
  'Missed duties are shown as "Missed" even where the landlord may hold evidence of reasonable endeavours.';

export const OUTCOME_LABELS: Readonly<Record<DutyOutcome, string>> = {
  met: 'Met',
  missed: 'Missed',
  missed_with_endeavours_evidence: 'Missed (endeavours evidence)',
  not_required: 'Not required',
  open: 'Not yet due',
};

function outcomeOf(status: Deadline['status']): DutyOutcome {
  switch (status) {
    case 'met':
      return 'met';
    case 'breached':
      return 'missed';
    case 'not_required':
      return 'not_required';
    case 'open':
      return 'open';
  }
}

/** Statutory duties only, in due-time order (ties keep the rule engine's order). */
export function buildDutyTable(deadlines: readonly Deadline[]): DutyRow[] {
  return deadlines
    .map((d, index) => ({ d, index }))
    .filter(({ d }) => !d.isProductTarget)
    .sort((a, b) => a.d.due_at.localeCompare(b.d.due_at) || a.index - b.index)
    .map(({ d }) => ({
      ruleId: d.rule_id,
      duty: d.description,
      dueAt: d.due_at,
      ...(d.completed_at ? { doneAt: d.completed_at } : {}),
      outcome: outcomeOf(d.status),
      engineStatus: d.status,
      startedBySeq: d.startedBySeq,
      ...(d.source_url ? { sourceUrl: d.source_url } : {}),
      ...(d.source_section ? { sourceSection: d.source_section } : {}),
      ...(d.needsLegalConfirmation ? { needsLegalConfirmation: true } : {}),
    }));
}
