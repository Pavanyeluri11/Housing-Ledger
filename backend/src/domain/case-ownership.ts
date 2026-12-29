/**
 * HL-007: case ownership. Pure (no AWS imports), so it is unit tested
 * directly.
 *
 * The owner is a landlord user id (admin or staff), set by a
 * `case_owner_assigned` ledger event `{ assignee_user_id,
 * previous_assignee_user_id?, missed_duties, after_missed_deadline }`. The
 * case record caches the latest one (`assignee_user_id`) for the queue;
 * the ledger is the source of truth. No email or name goes in the payload
 * (DECISIONS.md D12).
 */
import { computeDeadlines } from '../clock/rule-engine.js';
import { ruleSetByVersion } from '../clock/select-rule-set.js';
import { londonEndOfDayUtc, toLondonDate } from '../clock/london-time.js';
import { nextWorkingDayAfter, type HolidaySet } from '../clock/bank-holidays.js';
import { openingEventOf, type CaseEvent } from './types.js';

type LedgerEvent = CaseEvent;

/** The current owner from the log: the latest `case_owner_assigned` (by seq). */
export function currentOwnerOf(events: readonly LedgerEvent[]): string | undefined {
  const latest = [...events]
    .filter((e) => e.event_type === 'case_owner_assigned')
    .sort((a, b) => b.seq - a.seq)[0];
  const id = latest?.payload['assignee_user_id'];
  return typeof id === 'string' && id ? id : undefined;
}

/**
 * Statutory duties already missed at `at` (product targets excluded, as in
 * D13). Recorded on the assignment so "owner changed after a missed
 * deadline" is part of the permanent record and shows on the timeline.
 */
export function missedDutiesAt(events: readonly LedgerEvent[], at: Date, holidays: HolidaySet): string[] {
  const opening = openingEventOf(events);
  const version = opening?.payload['rule_set_version'];
  const ruleSet = ruleSetByVersion(typeof version === 'string' ? version : undefined);
  return computeDeadlines(ruleSet, events, holidays, at)
    .filter((d) => d.status === 'breached' && !d.isProductTarget)
    .map((d) => d.rule_id);
}

export interface AssignmentPayload {
  readonly assignee_user_id: string;
  readonly previous_assignee_user_id?: string;
  readonly missed_duties: readonly string[];
  readonly after_missed_deadline: boolean;
}

export function buildAssignmentPayload(
  events: readonly LedgerEvent[],
  assigneeUserId: string,
  at: Date,
  holidays: HolidaySet,
): { ok: true; payload: AssignmentPayload } | { ok: false; message: string } {
  const previous = currentOwnerOf(events);
  if (previous === assigneeUserId) return { ok: false, message: 'this person already owns the case' };
  const missed = missedDutiesAt(events, at, holidays);
  return {
    ok: true,
    payload: {
      assignee_user_id: assigneeUserId,
      ...(previous ? { previous_assignee_user_id: previous } : {}),
      missed_duties: missed,
      after_missed_deadline: missed.length > 0,
    },
  };
}

/**
 * "Unassigned cases older than 1 working day are flagged." Older than 1
 * working day = past 23:59:59 Europe/London on the first working day after
 * the awareness date (the same counting as the clocks, D9, and HL-002's
 * "logged late"). Closed cases and owned cases are never flagged.
 */
export function isUnassignedOverdue(
  c: { readonly assignee_user_id?: string; readonly awareness_at: string; readonly isOpen: boolean },
  now: Date,
  holidays: HolidaySet,
): boolean {
  if (!c.isOpen || c.assignee_user_id) return false;
  const awareness = new Date(c.awareness_at);
  if (Number.isNaN(awareness.getTime())) return false;
  const graceEnds = londonEndOfDayUtc(nextWorkingDayAfter(toLondonDate(awareness), holidays));
  return now.getTime() > graceEnds.getTime();
}
