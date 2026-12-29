/**
 * Awaab's Law Phase 2, revision 2 (HL-005). Same law and the same duties as
 * `awaab-phase2-2026-11-30` (which stays unchanged for the cases opened
 * under it: a published rule set is never edited). Only the written-summary
 * rule differs:
 *  - one summary per investigation ([G1] section 7: "Where multiple
 *    investigations are required for one issue, a social landlord must
 *    usually issue a written summary after each investigation");
 *  - met when the summary is GIVEN (`givenAt`), not when it is logged
 *    ([G1] 7.3; handled by the engine for every rule set);
 *  - "not required" once a validated `works_completed_notice` is recorded
 *    ([G1] section 7: no summary is needed if all required works are
 *    completed before the end of the 3 working days, but the tenant must
 *    still be told). This replaces the unvalidated `summary_exempt` waiver.
 */
import type { Rule, RuleSet } from '../../domain/types.js';
import { AWAAB_PHASE_2_GUIDANCE_URL, AWAAB_PHASE_2_RULE_SET } from './awaab-phase-2.js';

const WRITTEN_SUMMARY_TO_TENANT_R2: Rule = {
  rule_id: 'written_summary_3wd',
  description: 'Written summary to tenant',
  starts_on_event: 'investigation_logged',
  duration: 3,
  unit: 'working_days',
  appliesToClassifications: ['significant', 'emergency'],
  completedByEvent: 'summary_sent',
  perCycle: true,
  notRequiredByEvent: 'works_completed_notice',
  source_url: AWAAB_PHASE_2_GUIDANCE_URL,
  source_section: '7',
};

export const AWAAB_PHASE_2_R2_RULE_SET: RuleSet = {
  ...AWAAB_PHASE_2_RULE_SET,
  version: 'awaab-phase2-2026-11-30-r2',
  rules: AWAAB_PHASE_2_RULE_SET.rules.map((r) => (r.rule_id === 'written_summary_3wd' ? WRITTEN_SUMMARY_TO_TENANT_R2 : r)),
};
