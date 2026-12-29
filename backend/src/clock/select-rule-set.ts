/**
 * HL-001: picks the rule set for a case. Pure.
 *
 * Transitional provisions [G1] section 12: the duties apply when the
 * landlord becomes aware after the relevant time. So the rule set follows
 * the awareness instant: Phase 1 before 2026-11-30T00:00 Europe/London,
 * Phase 2 from then on. The chosen version is stored on the case
 * (`rule_set_version`) and in the `submitted` event payload, and every later
 * recompute looks it up by version (never re-selects).
 */
import type { HazardCategory, RuleSet } from '../domain/types.js';
import { AWAAB_PHASE_1_RULE_SET } from './rule-sets/awaab-phase-1.js';
import { AWAAB_PHASE_2_RULE_SET } from './rule-sets/awaab-phase-2.js';
import { AWAAB_PHASE_2_R2_RULE_SET } from './rule-sets/awaab-phase-2-r2.js';
import { isoDateToParts, londonWallClockToUtc } from './london-time.js';

/**
 * Newest first. A revision with the same effective_from (Phase 2 r2, HL-005)
 * is listed first, so new cases get it; cases already opened keep the
 * version stored on them.
 */
const RULE_SETS: readonly RuleSet[] = [AWAAB_PHASE_2_R2_RULE_SET, AWAAB_PHASE_2_RULE_SET, AWAAB_PHASE_1_RULE_SET];

function effectiveFromUtc(ruleSet: RuleSet): Date {
  return londonWallClockToUtc({ ...isoDateToParts(ruleSet.effective_from), hour: 0, minute: 0, second: 0 });
}

/**
 * @param hazardCategory - accepted so a future phase can vary by hazard;
 *   Phases 1 and 2 select on awareness time alone.
 */
export function selectRuleSet(awarenessAt: Date, hazardCategory?: HazardCategory): RuleSet {
  void hazardCategory;
  for (const ruleSet of RULE_SETS) {
    if (awarenessAt.getTime() >= effectiveFromUtc(ruleSet).getTime()) return ruleSet;
  }
  return AWAAB_PHASE_1_RULE_SET;
}

/** The rule set a case was opened under. Unknown or missing versions fall back to Phase 1 (every pre-HL-001 case). */
export function ruleSetByVersion(version: string | undefined): RuleSet {
  return RULE_SETS.find((r) => r.version === version) ?? AWAAB_PHASE_1_RULE_SET;
}

export const ALL_RULE_SETS = RULE_SETS;
