import { describe, it, expect } from 'vitest';
import { computeDeadlines } from '../src/clock/rule-engine.js';
import { AWAAB_PHASE_1_RULE_SET } from '../src/clock/rule-sets/awaab-phase-1.js';
import { AWAAB_PHASE_2_RULE_SET } from '../src/clock/rule-sets/awaab-phase-2.js';
import { selectRuleSet, ruleSetByVersion, ALL_RULE_SETS } from '../src/clock/select-rule-set.js';
import { loadFallbackHolidaySet } from '../src/clock/bank-holidays.js';
import { sealEvent, GENESIS_HASH } from '../src/ledger/hash-chain.js';
import { hazardCategoryOf, LEGACY_HAZARD_TO_CATEGORY } from '../src/domain/types.js';
import type { CaseEvent, CaseEventInput, CaseEventType, RuleSet } from '../src/domain/types.js';
import { deadlineKindLabel, ruleSetLabel } from '../../frontend/src/lib/deadline-labels.js';
import { plainStep } from '../src/domain/plain-steps.js';

const holidays = loadFallbackHolidaySet();

function chain(inputs: ReadonlyArray<Omit<CaseEventInput, 'case_id' | 'seq' | 'actor_id' | 'actor_role'>>): CaseEvent[] {
  const out: CaseEvent[] = [];
  let prev = GENESIS_HASH;
  inputs.forEach((input, seq) => {
    const sealed = sealEvent({ case_id: 'case-2', seq, actor_id: 'a', actor_role: 'landlord_staff', ...input }, prev);
    out.push(sealed);
    prev = sealed.hash;
  });
  return out;
}

const ev = (event_type: CaseEventType, at: string, payload: Record<string, unknown> = {}) => ({ event_type, at, payload });
const submitted = (at: string, category: string) => ev('submitted', at, { hazard_category: category });

function deadlinesFor(ruleSet: RuleSet, events: CaseEvent[], now = '2026-11-01T00:00:00Z') {
  return computeDeadlines(ruleSet, events, holidays, new Date(now));
}
const byId = (ds: ReturnType<typeof deadlinesFor>, id: string) => ds.find((d) => d.rule_id === id);

describe('selectRuleSet — transitional provisions [G1] section 12', () => {
  it('2026-11-29 23:59:59 Europe/London is Phase 1', () => {
    expect(selectRuleSet(new Date('2026-11-29T23:59:59Z'), 'excess_cold').version).toBe('awaab-phase1-2025-10-27');
  });
  it('2026-11-30 00:00:00 Europe/London is Phase 2', () => {
    // HL-005: new Phase 2 cases get revision r2 (same duties, per-investigation written summary).
    expect(selectRuleSet(new Date('2026-11-30T00:00:00Z'), 'excess_cold').version).toBe('awaab-phase2-2026-11-30-r2');
    expect(selectRuleSet(new Date('2026-11-30T00:00:00Z'), 'excess_cold').effective_from).toBe(AWAAB_PHASE_2_RULE_SET.effective_from);
  });
  it('ruleSetByVersion finds both versions and falls back to Phase 1 for old/unknown cases', () => {
    expect(ruleSetByVersion('awaab-phase2-2026-11-30')).toBe(AWAAB_PHASE_2_RULE_SET);
    expect(ruleSetByVersion('awaab-phase1-2025-10-27')).toBe(AWAAB_PHASE_1_RULE_SET);
    expect(ruleSetByVersion(undefined)).toBe(AWAAB_PHASE_1_RULE_SET);
  });
});

describe('Awaab Phase 2 rule set (HL-001 done-when)', () => {
  it('excess_cold, aware 2026-12-24 10:00 — investigate by 2027-01-12 23:59:59 (skips 25 Dec, 28 Dec, 1 Jan)', () => {
    const at = '2026-12-24T10:00:00Z';
    const ruleSet = selectRuleSet(new Date(at), 'excess_cold');
    expect(ruleSet.version.startsWith(AWAAB_PHASE_2_RULE_SET.version)).toBe(true);
    const d = byId(deadlinesFor(ruleSet, chain([submitted(at, 'excess_cold')]), at), 'significant_investigate_10wd');
    expect(d?.due_at).toBe('2027-01-12T23:59:59.000Z');
    expect(d?.isProductTarget).toBe(false);
  });

  it('excess_cold, aware 2026-11-29 12:00 — Phase 1 rules, so no significant-investigation clock', () => {
    const at = '2026-11-29T12:00:00Z';
    const ruleSet = selectRuleSet(new Date(at), 'excess_cold');
    expect(ruleSet).toBe(AWAAB_PHASE_1_RULE_SET);
    const ds = deadlinesFor(ruleSet, chain([submitted(at, 'excess_cold')]), at);
    expect(byId(ds, 'significant_investigate_10wd')).toBeUndefined();
  });

  it('falls classified emergency — one 24-calendar-hour clock for investigate + make safe, across the spring clock change', () => {
    // Aware Sat 27 Mar 2027 22:00 GMT; clocks go forward 01:00 on 28 Mar.
    const events = chain([
      submitted('2027-03-27T22:00:00Z', 'falls'),
      ev('classified', '2027-03-27T22:30:00Z', { classification: 'emergency' }),
    ]);
    const statutory = deadlinesFor(AWAAB_PHASE_2_RULE_SET, events).filter((d) => !d.isProductTarget);
    expect(statutory.map((d) => d.rule_id)).toEqual(['emergency_24h']);
    // Exactly 24 real hours later: 22:00Z = 23:00 BST.
    expect(statutory[0]!.due_at).toBe('2027-03-28T22:00:00.000Z');
  });

  const investigatedWed = [
    submitted('2026-12-14T09:00:00Z', 'excess_cold'),
    ev('classified', '2026-12-14T12:00:00Z', { classification: 'significant' }),
    ev('investigation_logged', '2026-12-23T15:00:00Z'),
  ] as const;

  it('investigation concluding Wed 2026-12-23 finding a significant hazard: summary 30 Dec, safety work 4 Jan, SPW-begin 4 Jan', () => {
    const ds = deadlinesFor(AWAAB_PHASE_2_RULE_SET, chain([...investigatedWed]));
    expect(byId(ds, 'written_summary_3wd')?.due_at).toBe('2026-12-30T23:59:59.000Z');
    expect(byId(ds, 'make_safe_5wd')?.due_at).toBe('2027-01-04T23:59:59.000Z');
    expect(byId(ds, 'spw_begin_5wd')?.due_at).toBe('2027-01-04T23:59:59.000Z');
    // No backstop until steps-taken is recorded.
    expect(byId(ds, 'spw_begin_backstop_12w')).toBeUndefined();
  });

  it('spw_steps_taken on 2027-01-04 meets SPW-begin and starts the 12-week backstop: 2027-03-17 23:59:59 (84 days after day 0)', () => {
    const ds = deadlinesFor(
      AWAAB_PHASE_2_RULE_SET,
      chain([...investigatedWed, ev('spw_steps_taken', '2027-01-04T11:00:00Z')]),
      '2027-01-05T00:00:00Z',
    );
    expect(byId(ds, 'spw_begin_5wd')?.status).toBe('met');
    const backstop = byId(ds, 'spw_begin_backstop_12w');
    expect(backstop?.due_at).toBe('2027-03-17T23:59:59.000Z');
    expect(backstop?.status).toBe('open');
    expect(backstop?.needsLegalConfirmation).toBe(true);
  });

  it('spw_begun meets the backstop, and starts the reasonable-time product target (met by spw_completed or legacy further_works_done)', () => {
    const base = [...investigatedWed, ev('spw_steps_taken', '2027-01-04T11:00:00Z'), ev('spw_begun', '2027-02-01T09:00:00Z')];
    const ds = deadlinesFor(AWAAB_PHASE_2_RULE_SET, chain(base), '2027-02-02T00:00:00Z');
    expect(byId(ds, 'spw_begin_backstop_12w')?.status).toBe('met');
    expect(byId(ds, 'spw_complete_reasonable_time')?.isProductTarget).toBe(true);
    expect(byId(ds, 'spw_complete_reasonable_time')?.status).toBe('open');
    const legacy = deadlinesFor(AWAAB_PHASE_2_RULE_SET, chain([...base, ev('further_works_done', '2027-02-10T09:00:00Z')]), '2027-02-11T00:00:00Z');
    expect(byId(legacy, 'spw_complete_reasonable_time')?.status).toBe('met');
  });

  it('other_hhsrs classified significant gets no statutory clocks (emergency-only)', () => {
    const ds = deadlinesFor(
      AWAAB_PHASE_2_RULE_SET,
      chain([submitted('2026-12-14T09:00:00Z', 'other_hhsrs'), ev('classified', '2026-12-14T10:00:00Z', { classification: 'significant' }), ev('investigation_logged', '2026-12-15T10:00:00Z')]),
    );
    expect(ds.filter((d) => !d.isProductTarget)).toEqual([]);
  });

  it('not_significant stops the statutory clocks, as in Phase 1', () => {
    const ds = deadlinesFor(
      AWAAB_PHASE_2_RULE_SET,
      chain([submitted('2026-12-14T09:00:00Z', 'falls'), ev('classified', '2026-12-14T10:00:00Z', { classification: 'not_significant' })]),
    );
    expect(ds.filter((d) => !d.isProductTarget)).toEqual([]);
  });

  it('a summary exemption recorded on made_safe removes the written-summary duty (minimum for HL-005)', () => {
    const ds = deadlinesFor(AWAAB_PHASE_2_RULE_SET, chain([...investigatedWed, ev('made_safe', '2026-12-24T10:00:00Z', { summary_exempt: true })]));
    expect(byId(ds, 'written_summary_3wd')).toBeUndefined();
    expect(byId(ds, 'make_safe_5wd')?.status).toBe('met');
  });

  it('every statutory Phase 2 rule has a non-empty source_url and source_section', () => {
    const statutory = AWAAB_PHASE_2_RULE_SET.rules.filter((r) => !r.isProductTarget);
    expect(statutory.length).toBeGreaterThan(0);
    for (const rule of statutory) {
      expect(rule.source_url, rule.rule_id).toMatch(/^https:\/\/www\.gov\.uk\//);
      expect(rule.source_section, rule.rule_id).toBeTruthy();
    }
  });

  it('deadlines carry their rule source through to the output', () => {
    const d = byId(deadlinesFor(AWAAB_PHASE_2_RULE_SET, chain([submitted('2026-12-14T09:00:00Z', 'excess_cold')])), 'significant_investigate_10wd');
    expect(d?.source_url).toBe(AWAAB_PHASE_2_RULE_SET.rules.find((r) => r.rule_id === 'significant_investigate_10wd')!.source_url);
    expect(d?.source_section).toBe('5.1.1');
  });
});

describe('hazard mapping (owner-approved, DECISIONS.md D11)', () => {
  it('maps every legacy value as approved', () => {
    expect(LEGACY_HAZARD_TO_CATEGORY).toEqual({
      damp_mould: 'damp_mould',
      gas_smell: 'fire_explosion',
      electrical_danger: 'electrical',
      no_heating_hot_water: 'excess_cold',
      water_leak: 'damp_mould',
      structural_danger: 'structural_collapse',
      other_emergency: 'other_hhsrs',
    });
  });
  it('hazardCategoryOf prefers a recorded category, else maps the legacy value, else undefined', () => {
    expect(hazardCategoryOf('falls', 'gas_smell')).toBe('falls');
    expect(hazardCategoryOf(undefined, 'gas_smell')).toBe('fire_explosion');
    expect(hazardCategoryOf('nonsense', 'nonsense')).toBeUndefined();
  });
  it('Phase 1 still matches old cases on their legacy value: water_leak gets no damp/mould clock', () => {
    const ds = deadlinesFor(AWAAB_PHASE_1_RULE_SET, chain([ev('submitted', '2026-11-09T10:00:00Z', { hazard_type: 'water_leak' })]));
    expect(byId(ds, 'significant_investigate_10wd')).toBeUndefined();
  });
});

describe('UI deadline labels', () => {
  it('no product-target rule, in any rule set, renders with the words "legal deadline"', () => {
    for (const ruleSet of ALL_RULE_SETS) {
      for (const rule of ruleSet.rules.filter((r) => r.isProductTarget)) {
        const label = deadlineKindLabel({ isProductTarget: true, ruleSetVersion: ruleSet.version, needsLegalConfirmation: rule.needsLegalConfirmation });
        expect(label.toLowerCase(), rule.rule_id).not.toContain('legal deadline');
        expect(rule.description.toLowerCase(), rule.rule_id).not.toMatch(/(?<!not a (confirmed )?)legal deadline/);
      }
    }
  });
  it('statutory rules are labelled as set by law; the backstop says a lawyer has not checked it yet', () => {
    expect(deadlineKindLabel({ isProductTarget: false })).toBe('Set by law');
    expect(deadlineKindLabel({ isProductTarget: false, needsLegalConfirmation: true })).toContain('not yet checked by a lawyer');
  });
  it('ruleSetLabel names the phase', () => {
    expect(ruleSetLabel('awaab-phase2-2026-11-30')).toBe("Awaab's Law, phase 2");
    expect(ruleSetLabel('awaab-phase1-2025-10-27')).toBe("Awaab's Law, phase 1");
    expect(ruleSetLabel(undefined)).toBeUndefined();
  });
});

describe('plain wording for every time limit (D24)', () => {
  it('every rule in every rule set has a plain name and time, with no legal jargon', () => {
    for (const rs of ALL_RULE_SETS) {
      for (const rule of rs.rules) {
        const step = plainStep(rule.rule_id, rule.description);
        expect(step.staff, rule.rule_id).not.toBe(rule.description);
        expect(step.timeAllowed, rule.rule_id).not.toBe('');
        for (const jargon of [/supplementary/i, /preventative/i, /significant hazard/i, /triage/i, /statutory/i, /investigat/i]) {
          expect(step.staff, rule.rule_id).not.toMatch(jargon);
          expect(step.tenant, rule.rule_id).not.toMatch(jargon);
        }
      }
    }
  });
});
