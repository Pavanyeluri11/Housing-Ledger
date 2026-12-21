/**
 * Awaab's Law Phase 1 rule set — versioned DATA, not hardcoded logic.
 * PRD section 6: "Rules are stored as versioned data, not hard-coded, so
 * later phases can be added as a new rule set."
 *
 * Sources (PRD section 6): Shelter, East Suffolk Council, summary of the
 * GOV.UK announcement of Awaab's Law Phase 1 (in force for social housing in
 * England since 27 October 2025).
 */

import type { Rule, RuleSet } from '../../domain/types.js';

const EMERGENCY_INVESTIGATE_AND_MAKE_SAFE: Rule = {
  rule_id: 'emergency_24h',
  description: 'Emergency hazard: investigate and make safe',
  starts_on_event: 'awareness',
  duration: 24,
  unit: 'calendar_hours',
  appliesToClassifications: ['emergency'],
  completedByEvent: 'made_safe',
};

const SIGNIFICANT_DAMP_MOULD_INVESTIGATE: Rule = {
  rule_id: 'significant_investigate_10wd',
  description: 'Significant damp and mould: investigate',
  starts_on_event: 'awareness',
  duration: 10,
  unit: 'working_days',
  appliesToHazards: ['damp_mould'],
  completedByEvent: 'investigation_logged',
  // Conservative default (PRD section 6): every damp/mould report starts
  // this clock at once, before triage — so this rule is NOT gated on
  // appliesToClassifications. It is cancelled/stopped only when the case is
  // later classified "not_significant" (handled by the rule engine, not by
  // a classification filter here).
};

const WRITTEN_SUMMARY_TO_TENANT: Rule = {
  rule_id: 'written_summary_3wd',
  description: 'Written summary to tenant',
  starts_on_event: 'investigation_logged',
  duration: 3,
  unit: 'working_days',
  appliesToClassifications: ['significant', 'emergency'],
  completedByEvent: 'summary_sent',
};

const MAKE_SAFE_SIGNIFICANT_HAZARD: Rule = {
  rule_id: 'make_safe_5wd',
  description: 'Make safe, where a significant hazard is confirmed',
  starts_on_event: 'investigation_logged',
  duration: 5,
  unit: 'working_days',
  appliesToClassifications: ['significant'],
  completedByEvent: 'made_safe',
};

/**
 * "Reasonable time" for further works, PRD section 6: "configurable, open
 * question". A provisional, clearly-labelled-as-provisional default of 20
 * working days is used so the system has SOME clock rather than none; this
 * is flagged in DECISIONS.md and PRD section 14 as needing legal/compliance
 * sign-off before pilot, and is why `isProductTarget` is true here — it must
 * never be presented to a user as a statutory Awaab's Law deadline.
 */
const FURTHER_WORKS_REASONABLE_TIME: Rule = {
  rule_id: 'further_works_reasonable_time_provisional',
  description: 'Further works (provisional "reasonable time" default — not a confirmed legal deadline)',
  starts_on_event: 'made_safe',
  duration: 20,
  unit: 'working_days',
  appliesToClassifications: ['significant', 'emergency'],
  isProductTarget: true,
  completedByEvent: 'further_works_done',
};

/**
 * Product-level target (PRD section 6): "A product-level alert also asks
 * staff to triage within 1 working day. That alert is a product target, not
 * a legal deadline, and is labelled as such."
 */
const TRIAGE_PRODUCT_TARGET: Rule = {
  rule_id: 'triage_target_1wd',
  description: 'Staff should triage within 1 working day (product target, not a legal deadline)',
  starts_on_event: 'awareness',
  duration: 1,
  unit: 'working_days',
  isProductTarget: true,
  completedByEvent: 'classified',
};

export const AWAAB_PHASE_1_RULE_SET: RuleSet = {
  version: 'awaab-phase1-2025-10-27',
  effective_from: '2025-10-27',
  rules: [
    EMERGENCY_INVESTIGATE_AND_MAKE_SAFE,
    SIGNIFICANT_DAMP_MOULD_INVESTIGATE,
    WRITTEN_SUMMARY_TO_TENANT,
    MAKE_SAFE_SIGNIFICANT_HAZARD,
    FURTHER_WORKS_REASONABLE_TIME,
    TRIAGE_PRODUCT_TARGET,
  ],
};
