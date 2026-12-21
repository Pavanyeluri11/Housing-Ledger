/**
 * The pure compliance-clock engine.
 *
 * PRD section 6, Implementation: "Put the logic in a pure clock module:
 * computeDeadlines(ruleSet, events, holidays) -> Deadline[]" and "Deadlines
 * are recomputed from the event log, never stored as the only source of
 * truth." This file is that function and nothing else — no AWS SDK, no I/O,
 * fully deterministic given its three inputs.
 */

import type {
  CaseEvent,
  CaseEventType,
  CaseClassification,
  Deadline,
  DeadlineStatus,
  HazardType,
  Rule,
  RuleSet,
} from '../domain/types.js';
import type { HolidaySet } from './bank-holidays.js';
import { addWorkingDaysSkippingHolidays, nextWorkingDayAfter } from './bank-holidays.js';
import { toLondonDate, londonEndOfDayUtc } from './london-time.js';

/** Extracted, denormalised facts about a case read off its event log — everything a Rule needs to decide applicability and find its start event. */
interface CaseFacts {
  readonly hazardType: HazardType | undefined;
  readonly classification: CaseClassification | undefined;
  /** seq -> event, for every event type that can start or complete a rule's clock. */
  readonly eventsByType: ReadonlyMap<CaseEventType, CaseEvent>;
  readonly awarenessAt: string | undefined;
  readonly awarenessSeq: number | undefined;
}

function extractCaseFacts(events: readonly CaseEvent[]): CaseFacts {
  const eventsByType = new Map<CaseEventType, CaseEvent>();
  let hazardType: HazardType | undefined;
  let classification: CaseClassification | undefined;
  let awarenessAt: string | undefined;
  let awarenessSeq: number | undefined;

  for (const event of events) {
    // First occurrence of each type wins — a rule's clock starts/completes
    // at the FIRST time its trigger event happened, not the most recent.
    if (!eventsByType.has(event.event_type)) {
      eventsByType.set(event.event_type, event);
    }
    if (event.event_type === 'submitted' && awarenessAt === undefined) {
      awarenessAt = event.at;
      awarenessSeq = event.seq;
      const payloadHazard = event.payload['hazard_type'];
      if (typeof payloadHazard === 'string') hazardType = payloadHazard as HazardType;
    }
    if (event.event_type === 'classified' && classification === undefined) {
      const payloadClassification = event.payload['classification'];
      if (typeof payloadClassification === 'string') {
        classification = payloadClassification as CaseClassification;
      }
    }
  }

  return { hazardType, classification, eventsByType, awarenessAt, awarenessSeq };
}

function ruleApplies(rule: Rule, facts: CaseFacts): boolean {
  if (rule.appliesToHazards && (!facts.hazardType || !rule.appliesToHazards.includes(facts.hazardType))) {
    return false;
  }
  if (rule.appliesToClassifications) {
    if (!facts.classification || !rule.appliesToClassifications.includes(facts.classification)) {
      return false;
    }
  }
  // "Classifying a case as not_significant stops the Awaab's Law clocks"
  // (PRD section 6) — a rule gated on significant/emergency classifications
  // never even starts for a case classified not_significant, and the
  // conservative-default damp/mould investigation rule (no classification
  // gate) is explicitly cancelled once that classification is recorded.
  if (facts.classification === 'not_significant' && !rule.isProductTarget) {
    return false;
  }
  return true;
}

function findStartEvent(rule: Rule, facts: CaseFacts): { at: string; seq: number } | undefined {
  if (rule.starts_on_event === 'awareness') {
    if (facts.awarenessAt === undefined || facts.awarenessSeq === undefined) return undefined;
    return { at: facts.awarenessAt, seq: facts.awarenessSeq };
  }
  const startEvent = facts.eventsByType.get(rule.starts_on_event);
  if (!startEvent) return undefined;
  return { at: startEvent.at, seq: startEvent.seq };
}

function computeDueAt(rule: Rule, startAt: Date, holidays: HolidaySet): Date {
  if (rule.unit === 'calendar_hours') {
    return new Date(startAt.getTime() + rule.duration * 60 * 60 * 1000);
  }
  // working_days: PRD section 6 default convention — counting starts on the
  // NEXT working day after the start instant's calendar date, and the
  // deadline falls at 23:59:59 Europe/London on the Nth working day counted
  // that way (DECISIONS.md D9; provisional pending legal sign-off).
  const startDate = toLondonDate(startAt);
  const firstCountedDay = nextWorkingDayAfter(startDate, holidays);
  // nextWorkingDayAfter already lands on working day #1; advancing
  // (duration - 1) further working days reaches working day #duration.
  const dueDate =
    rule.duration <= 1
      ? firstCountedDay
      : addWorkingDaysSkippingHolidays(firstCountedDay, rule.duration - 1, holidays);
  return londonEndOfDayUtc(dueDate);
}

function computeStatus(dueAt: Date, completedAt: Date | undefined, now: Date): DeadlineStatus {
  if (completedAt !== undefined) {
    return completedAt.getTime() <= dueAt.getTime() ? 'met' : 'breached';
  }
  return now.getTime() > dueAt.getTime() ? 'breached' : 'open';
}

/**
 * Computes every applicable deadline for a case from its rule set and event
 * log. Pure and deterministic: same three inputs always produce the same
 * output, which is what lets this be tested with fixed clocks and fixed
 * bank-holiday data (PRD section 12) and recomputed on demand rather than
 * trusted as stored state (PRD section 6).
 *
 * @param now - the instant to evaluate "is this breached yet" against.
 *   Passed explicitly (never read from the system clock inside this module)
 *   so tests can pin it exactly, per PRD section 12's "fixed clocks" requirement.
 */
export function computeDeadlines(
  ruleSet: RuleSet,
  events: readonly CaseEvent[],
  holidays: HolidaySet,
  now: Date,
): Deadline[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const facts = extractCaseFacts(sorted);
  const caseId = sorted[0]?.case_id;
  if (caseId === undefined) return [];

  const deadlines: Deadline[] = [];

  for (const rule of ruleSet.rules) {
    if (!ruleApplies(rule, facts)) continue;

    const start = findStartEvent(rule, facts);
    if (!start) continue; // clock hasn't started yet

    const dueAt = computeDueAt(rule, new Date(start.at), holidays);
    const completionEvent = facts.eventsByType.get(rule.completedByEvent);
    const completedAt = completionEvent ? new Date(completionEvent.at) : undefined;
    const status = computeStatus(dueAt, completedAt, now);

    deadlines.push({
      case_id: caseId,
      rule_id: rule.rule_id,
      description: rule.description,
      due_at: dueAt.toISOString(),
      status,
      isProductTarget: rule.isProductTarget ?? false,
      startedBySeq: start.seq,
    });
  }

  return deadlines;
}

/**
 * Fraction of a deadline's total window that has elapsed at `now`, clamped
 * to [0, 1+]. Drives FR-09's countdown colour (amber >= 0.5, red >= 0.8 or
 * breached) and FR-11's 50%/80% warning-email trigger points. `startedAt` is
 * the instant the rule's clock began (the `start.at` used by
 * {@link computeDueAt}); callers get it from the same event the Deadline's
 * `startedBySeq` points at.
 */
export function elapsedFraction(startedAt: Date, dueAt: Date, now: Date): number {
  const total = dueAt.getTime() - startedAt.getTime();
  if (total <= 0) return 1;
  const elapsed = now.getTime() - startedAt.getTime();
  return elapsed / total;
}

