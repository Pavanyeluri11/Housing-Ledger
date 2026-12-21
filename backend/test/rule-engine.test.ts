import { describe, it, expect } from 'vitest';
import { computeDeadlines, elapsedFraction } from '../src/clock/rule-engine.js';
import { AWAAB_PHASE_1_RULE_SET } from '../src/clock/rule-sets/awaab-phase-1.js';
import { loadFallbackHolidaySet } from '../src/clock/bank-holidays.js';
import { sealEvent, GENESIS_HASH } from '../src/ledger/hash-chain.js';
import type { CaseEvent, CaseEventInput } from '../src/domain/types.js';

const holidays = loadFallbackHolidaySet();

function buildChain(inputs: readonly CaseEventInput[]): CaseEvent[] {
  const events: CaseEvent[] = [];
  let prevHash = GENESIS_HASH;
  for (const input of inputs) {
    const sealed = sealEvent(input, prevHash);
    events.push(sealed);
    prevHash = sealed.hash;
  }
  return events;
}

function submitted(at: string, hazard: string, overrides: Partial<CaseEventInput> = {}): CaseEventInput {
  return {
    case_id: 'case-1',
    seq: 0,
    event_type: 'submitted',
    actor_id: 'tenant-1',
    actor_role: 'tenant',
    at,
    payload: { hazard_type: hazard },
    ...overrides,
  };
}

function classified(seq: number, at: string, classification: string): CaseEventInput {
  return {
    case_id: 'case-1',
    seq,
    event_type: 'classified',
    actor_id: 'staff-1',
    actor_role: 'landlord_staff',
    at,
    payload: { classification },
  };
}

function investigationLogged(seq: number, at: string): CaseEventInput {
  return {
    case_id: 'case-1',
    seq,
    event_type: 'investigation_logged',
    actor_id: 'staff-1',
    actor_role: 'landlord_staff',
    at,
    payload: {},
  };
}

describe('computeDeadlines — Awaab Phase 1 rule set', () => {
  it('AC-01: damp report submitted Monday 10:00, no bank holidays nearby — investigation due 23:59:59 Monday two weeks later', () => {
    // 2026-11-09 is a Monday with no England & Wales bank holiday in the
    // surrounding fortnight (confirmed against the fallback dataset).
    const events = buildChain([submitted('2026-11-09T10:00:00.000Z', 'damp_mould')]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-09T10:00:01Z'));
    const investigate = deadlines.find((d) => d.rule_id === 'significant_investigate_10wd');
    expect(investigate).toBeDefined();
    // Monday 11-09 -> next working day Tue 11-10 (day 1) -> day 10 = Mon 11-23
    // (two weeks after the original Monday).
    expect(investigate!.due_at).toBe('2026-11-23T23:59:59.000Z');
    expect(investigate!.status).toBe('open');
  });

  it('AC-04: emergency report at 22:00 — deadline exactly 24 CALENDAR hours later, DST handled', () => {
    // Pick a date where the UK is on GMT so the raw 24h arithmetic is easy
    // to hand-verify, then separately confirm a case straddling the clock
    // change produces a UTC instant exactly 24h later regardless (since
    // the emergency rule is calendar-hours, not working-days, it must NOT
    // be adjusted for DST at all — the 24 hours is wall-clock-UTC-exact).
    const events = buildChain([
      submitted('2026-11-13T22:00:00.000Z', 'gas_smell'),
      classified(1, '2026-11-13T22:05:00.000Z', 'emergency'),
    ]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-13T22:00:01Z'));
    const emergency = deadlines.find((d) => d.rule_id === 'emergency_24h');
    expect(emergency).toBeDefined();
    expect(emergency!.due_at).toBe('2026-11-14T22:00:00.000Z'); // exactly 24h later, to the second
  });

  it('AC-04b: a 24-calendar-hour emergency clock spanning the spring DST change still elapses exactly 24 hours of real time', () => {
    // UK clocks spring forward 2026-03-29 at 01:00 GMT -> 02:00 BST. An
    // emergency reported just before that still owes exactly 24 real hours,
    // not 24 "wall clock" hours (which would be impossible/ambiguous across
    // the jump) — calendar_hours deliberately bypasses all Europe/London
    // wall-clock logic for exactly this reason.
    const events = buildChain([
      submitted('2026-03-28T20:00:00.000Z', 'electrical_danger'),
      classified(1, '2026-03-28T20:05:00.000Z', 'emergency'),
    ]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-03-28T20:00:01Z'));
    const emergency = deadlines.find((d) => d.rule_id === 'emergency_24h');
    expect(emergency!.due_at).toBe('2026-03-29T20:00:00.000Z');
  });

  it('AC-05: investigation concluded Wednesday — summary due Monday (3wd), make-safe due the following Wednesday (5wd)', () => {
    const events = buildChain([
      submitted('2026-11-04T09:00:00.000Z', 'damp_mould'), // some earlier Wednesday
      classified(1, '2026-11-05T09:00:00.000Z', 'significant'),
      investigationLogged(2, '2026-11-11T09:00:00.000Z'), // Wednesday
    ]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-11T09:00:01Z'));
    const summary = deadlines.find((d) => d.rule_id === 'written_summary_3wd');
    const makeSafe = deadlines.find((d) => d.rule_id === 'make_safe_5wd');
    expect(summary!.due_at).toBe('2026-11-16T23:59:59.000Z'); // Monday
    expect(makeSafe!.due_at).toBe('2026-11-18T23:59:59.000Z'); // following Wednesday
  });

  it('classifying a case "not_significant" stops the Awaab clocks (section 6)', () => {
    const events = buildChain([
      submitted('2026-11-09T10:00:00.000Z', 'damp_mould'),
      classified(1, '2026-11-10T09:00:00.000Z', 'not_significant'),
    ]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-10T09:00:01Z'));
    // The conservative-default investigate clock, and the emergency/summary/
    // make-safe clocks (all gated on significant/emergency), must ALL be
    // absent once not_significant is recorded.
    expect(deadlines.find((d) => d.rule_id === 'significant_investigate_10wd')).toBeUndefined();
    expect(deadlines.find((d) => d.rule_id === 'emergency_24h')).toBeUndefined();
    // The product-target triage reminder is NOT a legal clock and is
    // unaffected by classification outcome.
    expect(deadlines.find((d) => d.rule_id === 'triage_target_1wd')).toBeDefined();
  });

  it('before classification happens, the conservative-default investigate clock has already started', () => {
    // "Conservative default: every damp and mould report starts the
    // 10-working-day investigation clock at once, before triage."
    const events = buildChain([submitted('2026-11-09T10:00:00.000Z', 'damp_mould')]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-09T10:00:01Z'));
    expect(deadlines.find((d) => d.rule_id === 'significant_investigate_10wd')).toBeDefined();
  });

  it('a non-damp hazard (e.g. gas_smell) does not get the damp/mould-specific investigate clock', () => {
    const events = buildChain([submitted('2026-11-09T10:00:00.000Z', 'gas_smell')]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-09T10:00:01Z'));
    expect(deadlines.find((d) => d.rule_id === 'significant_investigate_10wd')).toBeUndefined();
  });

  it('a rule never starts if its trigger event has not occurred yet', () => {
    const events = buildChain([submitted('2026-11-09T10:00:00.000Z', 'damp_mould')]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-09T10:00:01Z'));
    expect(deadlines.find((d) => d.rule_id === 'written_summary_3wd')).toBeUndefined(); // needs investigation_logged
    expect(deadlines.find((d) => d.rule_id === 'make_safe_5wd')).toBeUndefined();
  });

  it('status is "met" when the completing event happened before the due date', () => {
    const events = buildChain([
      submitted('2026-11-09T10:00:00.000Z', 'damp_mould'),
      classified(1, '2026-11-10T09:00:00.000Z', 'significant'),
      investigationLogged(2, '2026-11-11T09:00:00.000Z'),
      { // summary_sent well before the 3wd deadline (2026-11-16)
        case_id: 'case-1',
        seq: 3,
        event_type: 'summary_sent',
        actor_id: 'staff-1',
        actor_role: 'landlord_staff',
        at: '2026-11-12T09:00:00.000Z',
        payload: {},
      },
    ]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-20T00:00:00Z'));
    const summary = deadlines.find((d) => d.rule_id === 'written_summary_3wd');
    expect(summary!.status).toBe('met');
  });

  it('status is "breached" when the completing event happened after the due date', () => {
    const events = buildChain([
      submitted('2026-11-09T10:00:00.000Z', 'damp_mould'),
      classified(1, '2026-11-10T09:00:00.000Z', 'significant'),
      investigationLogged(2, '2026-11-11T09:00:00.000Z'), // summary due 2026-11-16 23:59:59
      {
        case_id: 'case-1',
        seq: 3,
        event_type: 'summary_sent',
        actor_id: 'staff-1',
        actor_role: 'landlord_staff',
        at: '2026-11-20T09:00:00.000Z', // after the deadline
        payload: {},
      },
    ]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-21T00:00:00Z'));
    const summary = deadlines.find((d) => d.rule_id === 'written_summary_3wd');
    expect(summary!.status).toBe('breached');
  });

  it('status is "breached" (not "open") once "now" passes the due date with no completing event — PRD FR-12/AC-12 basis', () => {
    const events = buildChain([
      submitted('2026-11-09T10:00:00.000Z', 'damp_mould'),
      classified(1, '2026-11-10T09:00:00.000Z', 'significant'),
      investigationLogged(2, '2026-11-11T09:00:00.000Z'), // summary due 2026-11-16 23:59:59
    ]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-17T00:00:00Z'));
    const summary = deadlines.find((d) => d.rule_id === 'written_summary_3wd');
    expect(summary!.status).toBe('breached');
  });

  it('status is "open" while now is before the due date and no completing event exists', () => {
    const events = buildChain([
      submitted('2026-11-09T10:00:00.000Z', 'damp_mould'),
      classified(1, '2026-11-10T09:00:00.000Z', 'significant'),
      investigationLogged(2, '2026-11-11T09:00:00.000Z'),
    ]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-15T00:00:00Z'));
    const summary = deadlines.find((d) => d.rule_id === 'written_summary_3wd');
    expect(summary!.status).toBe('open');
  });

  it('is deterministic: recomputing from the same event log and fixed "now" produces identical results', () => {
    const events = buildChain([submitted('2026-11-09T10:00:00.000Z', 'damp_mould')]);
    const now = new Date('2026-11-09T10:00:01Z');
    const a = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, now);
    const b = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, now);
    expect(a).toEqual(b);
  });

  it('every rule marked isProductTarget: true is labelled as such in its output, never conflated with a legal deadline', () => {
    const events = buildChain([submitted('2026-11-09T10:00:00.000Z', 'damp_mould')]);
    const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, new Date('2026-11-09T10:00:01Z'));
    const triage = deadlines.find((d) => d.rule_id === 'triage_target_1wd');
    expect(triage!.isProductTarget).toBe(true);
    const investigate = deadlines.find((d) => d.rule_id === 'significant_investigate_10wd');
    expect(investigate!.isProductTarget).toBe(false);
  });

  it('returns an empty array for an empty event log', () => {
    expect(computeDeadlines(AWAAB_PHASE_1_RULE_SET, [], holidays, new Date())).toEqual([]);
  });
});

describe('elapsedFraction', () => {
  it('returns 0 at the exact start instant', () => {
    const start = new Date('2026-11-09T10:00:00Z');
    const due = new Date('2026-11-23T23:59:59Z');
    expect(elapsedFraction(start, due, start)).toBe(0);
  });

  it('returns 0.5 at the halfway point — drives the amber countdown threshold (FR-09)', () => {
    const start = new Date('2026-01-01T00:00:00Z');
    const due = new Date('2026-01-03T00:00:00Z'); // 48h window
    const halfway = new Date('2026-01-02T00:00:00Z'); // +24h
    expect(elapsedFraction(start, due, halfway)).toBe(0.5);
  });

  it('returns 0.8 at the 80% point — drives the red countdown threshold (FR-09)', () => {
    const start = new Date('2026-01-01T00:00:00Z');
    const due = new Date('2026-01-06T00:00:00Z'); // 5 days = 120h
    const eighty = new Date('2026-01-05T00:00:00Z'); // 96h in = 80%
    expect(elapsedFraction(start, due, eighty)).toBe(0.8);
  });

  it('returns a value > 1 once the deadline has passed (breached)', () => {
    const start = new Date('2026-01-01T00:00:00Z');
    const due = new Date('2026-01-02T00:00:00Z');
    const after = new Date('2026-01-03T00:00:00Z');
    expect(elapsedFraction(start, due, after)).toBeGreaterThan(1);
  });
});
