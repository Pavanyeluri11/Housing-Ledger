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
  HazardCategory,
  HazardType,
  Rule,
  RuleSet,
} from '../domain/types.js';
import { awarenessAtOf, effectiveAtOf, hazardCategoryOf, OPENING_EVENT_TYPES } from '../domain/types.js';
import type { HolidaySet } from './bank-holidays.js';
import { addWorkingDaysSkippingHolidays, nextWorkingDayAfter } from './bank-holidays.js';
import { toLondonDate, londonEndOfDayUtc, type DateParts } from './london-time.js';

/** Extracted, denormalised facts about a case read off its event log — everything a Rule needs to decide applicability and find its start event. */
interface CaseFacts {
  /** Legacy (Phase 1 era) hazard value, if the case recorded one. */
  readonly hazardType: HazardType | undefined;
  /** HL-001 category: recorded on new cases, mapped from hazardType on old ones. */
  readonly hazardCategory: HazardCategory | undefined;
  readonly classification: CaseClassification | undefined;
  /** seq -> event, for every event type that can start or complete a rule's clock. */
  readonly eventsByType: ReadonlyMap<CaseEventType, CaseEvent>;
  readonly awarenessAt: string | undefined;
  readonly awarenessSeq: number | undefined;
  /** Every event, by seq (HL-005 per-cycle rules need all occurrences, not just the first). */
  readonly allEvents: readonly CaseEvent[];
}

function extractCaseFacts(events: readonly CaseEvent[]): CaseFacts {
  const eventsByType = new Map<CaseEventType, CaseEvent>();
  let hazardType: HazardType | undefined;
  let hazardCategory: HazardCategory | undefined;
  let classification: CaseClassification | undefined;
  let awarenessAt: string | undefined;
  let awarenessSeq: number | undefined;

  for (const event of events) {
    // First occurrence of each type wins — a rule's clock starts/completes
    // at the FIRST time its trigger event happened, not the most recent.
    if (!eventsByType.has(event.event_type)) {
      eventsByType.set(event.event_type, event);
    }
    // The opening event: a tenant `submitted` or a staff-logged
    // `case_opened` (HL-002). For `case_opened`, awareness is the
    // staff-entered time in the payload, not the (later) entry time.
    if (OPENING_EVENT_TYPES.has(event.event_type) && awarenessAt === undefined) {
      awarenessAt = awarenessAtOf(event);
      awarenessSeq = event.seq;
      const payloadHazard = event.payload['hazard_type'];
      if (typeof payloadHazard === 'string') hazardType = payloadHazard as HazardType;
      hazardCategory = hazardCategoryOf(event.payload['hazard_category'], payloadHazard);
    }
    // The classification in force is the LATEST one (HL-015): a
    // `reclassified` event overrides the original `classified` event. Clocks
    // keyed on awareness still count from the original report.
    if (event.event_type === 'classified') {
      const payloadClassification = event.payload['classification'];
      if (typeof payloadClassification === 'string') {
        classification = payloadClassification as CaseClassification;
      }
    }
    if (event.event_type === 'reclassified') {
      const to = event.payload['to'];
      if (typeof to === 'string') classification = to as CaseClassification;
    }
  }

  return { hazardType, hazardCategory, classification, eventsByType, awarenessAt, awarenessSeq, allEvents: events };
}

function ruleApplies(rule: Rule, ruleSet: RuleSet, facts: CaseFacts): boolean {
  if (rule.appliesToHazards) {
    // Old cases match on their legacy hazard value. New cases have no legacy
    // value, so they match on their category (only `damp_mould` is spelled
    // the same in both vocabularies, which is what Phase 1 needs).
    const hazard: string | undefined = facts.hazardType ?? facts.hazardCategory;
    if (!hazard || !(rule.appliesToHazards as readonly string[]).includes(hazard)) return false;
  }
  if (rule.appliesToCategories) {
    if (!facts.hazardCategory || !rule.appliesToCategories.includes(facts.hazardCategory)) return false;
  }
  if (rule.notForClassifications && facts.classification && rule.notForClassifications.includes(facts.classification)) {
    return false;
  }
  if (rule.onlyIfEvent && !facts.eventsByType.has(rule.onlyIfEvent)) {
    return false;
  }
  if (rule.waivedBy && facts.eventsByType.get(rule.waivedBy.event)?.payload[rule.waivedBy.payloadFlag] === true) {
    return false;
  }
  // Phase 2: a category outside the "significant" list (other_hhsrs) has
  // statutory duties only as an emergency.
  if (
    ruleSet.significantCategories &&
    facts.classification === 'significant' &&
    !rule.isProductTarget &&
    (!facts.hazardCategory || !ruleSet.significantCategories.includes(facts.hazardCategory))
  ) {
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

function addCalendarDays(date: DateParts, days: number): DateParts {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function computeDueAt(rule: Rule, startAt: Date, holidays: HolidaySet): Date {
  if (rule.unit === 'calendar_hours') {
    return new Date(startAt.getTime() + rule.duration * 60 * 60 * 1000);
  }
  if (rule.unit === 'calendar_days') {
    // The start instant's London date is day 0; due 23:59:59 Europe/London
    // on day N (HL-001 12-week backstop: 84 calendar days).
    return londonEndOfDayUtc(addCalendarDays(toLondonDate(startAt), rule.duration));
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

function completionTypes(rule: Rule): readonly CaseEventType[] {
  return typeof rule.completedByEvent === 'string' ? [rule.completedByEvent] : rule.completedByEvent;
}

/** Earliest effective time among `events` (a summary counts when GIVEN: effectiveAtOf). */
function earliestOf(events: readonly CaseEvent[]): Date | undefined {
  let earliest: Date | undefined;
  for (const event of events) {
    const at = new Date(effectiveAtOf(event));
    if (earliest === undefined || at.getTime() < earliest.getTime()) earliest = at;
  }
  return earliest;
}

function earliestCompletion(rule: Rule, facts: CaseFacts): Date | undefined {
  return earliestOf(completionTypes(rule).flatMap((type) => {
    const event = facts.eventsByType.get(type);
    return event ? [event] : [];
  }));
}

/**
 * HL-005: the events that belong to one cycle (e.g. one investigation). An
 * event names its cycle with `payload.investigationSeq`; one that doesn't
 * belongs to the cycle it was logged in (after this start, before the next).
 */
function eventsInCycle(all: readonly CaseEvent[], types: readonly CaseEventType[], startSeq: number, nextStartSeq: number | undefined): CaseEvent[] {
  return all.filter((e) => {
    if (!types.includes(e.event_type)) return false;
    const named = e.payload['investigationSeq'];
    if (typeof named === 'number') return named === startSeq;
    return e.seq > startSeq && (nextStartSeq === undefined || e.seq < nextStartSeq);
  });
}

function computeStatus(dueAt: Date, completedAt: Date | undefined, now: Date, notRequired = false): DeadlineStatus {
  if (notRequired) return 'not_required';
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

  const push = (rule: Rule, ruleId: string, start: { at: string; seq: number }, dueAt: Date, status: DeadlineStatus, completedAt: Date | undefined) => {
    deadlines.push({
      case_id: caseId,
      rule_id: ruleId,
      description: rule.description,
      due_at: dueAt.toISOString(),
      status,
      // HL-008: the evidence pack's duty table shows "done at" from here, not from a second calculation.
      ...(completedAt !== undefined && status !== 'not_required' ? { completed_at: completedAt.toISOString() } : {}),
      isProductTarget: rule.isProductTarget ?? false,
      startedBySeq: start.seq,
      startedAt: new Date(start.at).toISOString(),
      ...(rule.source_url ? { source_url: rule.source_url } : {}),
      ...(rule.source_section ? { source_section: rule.source_section } : {}),
      ...(rule.needsLegalConfirmation ? { needsLegalConfirmation: true } : {}),
    });
  };

  for (const rule of ruleSet.rules) {
    if (!ruleApplies(rule, ruleSet, facts)) continue;

    // HL-005: one deadline per occurrence of the start event (a written
    // summary after EACH investigation). The first cycle keeps the plain
    // rule_id, so a single-investigation case looks exactly as before.
    if (rule.perCycle && rule.starts_on_event !== 'awareness') {
      const starts = sorted.filter((e) => e.event_type === rule.starts_on_event);
      starts.forEach((startEvent, i) => {
        const nextSeq = starts[i + 1]?.seq;
        const start = { at: startEvent.at, seq: startEvent.seq };
        const dueAt = computeDueAt(rule, new Date(start.at), holidays);
        const completedAt = earliestOf(eventsInCycle(sorted, completionTypes(rule), start.seq, nextSeq));
        const notRequired = rule.notRequiredByEvent
          ? eventsInCycle(sorted, [rule.notRequiredByEvent], start.seq, nextSeq).length > 0
          : false;
        const status = computeStatus(dueAt, completedAt, now, notRequired);
        if (i === 0) push(rule, rule.rule_id, start, dueAt, status, completedAt);
        else push({ ...rule, description: `${rule.description} (investigation ${i + 1})` }, `${rule.rule_id}__${start.seq}`, start, dueAt, status, completedAt);
      });
      continue;
    }

    const start = findStartEvent(rule, facts);
    if (!start) continue; // clock hasn't started yet

    const dueAt = computeDueAt(rule, new Date(start.at), holidays);
    const completedAt = earliestCompletion(rule, facts);
    const notRequired = rule.notRequiredByEvent ? facts.eventsByType.has(rule.notRequiredByEvent) : false;
    push(rule, rule.rule_id, start, dueAt, computeStatus(dueAt, completedAt, now, notRequired), completedAt);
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

