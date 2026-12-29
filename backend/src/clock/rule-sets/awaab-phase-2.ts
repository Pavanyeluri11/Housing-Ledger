/**
 * Awaab's Law Phase 2 rule set (HL-001) — versioned DATA, like Phase 1.
 *
 * In force for social housing in England since 30 November 2026. Source for
 * every statutory rule: MHCLG, "Awaab's Law Phase 2: guidance for social
 * landlords" [G1]. The regulations' own text was not checked; a person must
 * confirm these rules against the amended regulations before any real
 * customer relies on them (ROADMAP HL-001 risks; DECISIONS.md D11).
 */

import type { Rule, RuleSet } from '../../domain/types.js';
import { SIGNIFICANT_HAZARD_CATEGORIES } from '../../domain/types.js';

export const AWAAB_PHASE_2_GUIDANCE_URL =
  'https://www.gov.uk/government/publications/awaabs-law-phase-2-guidance-for-social-housing-landlords/awaabs-law-phase-2-guidance-for-social-landlords';

const EMERGENCY_INVESTIGATE_AND_MAKE_SAFE: Rule = {
  rule_id: 'emergency_24h',
  description: 'Emergency hazard: investigate and make safe',
  starts_on_event: 'awareness',
  duration: 24,
  unit: 'calendar_hours',
  // Any category, including other_hhsrs ([G1] 4.1: every HHSRS hazard except overcrowding).
  appliesToClassifications: ['emergency'],
  completedByEvent: 'made_safe',
  source_url: AWAAB_PHASE_2_GUIDANCE_URL,
  source_section: '6',
};

const SIGNIFICANT_INVESTIGATE: Rule = {
  rule_id: 'significant_investigate_10wd',
  description: 'Significant hazard: investigate',
  starts_on_event: 'awareness',
  duration: 10,
  unit: 'working_days',
  appliesToCategories: SIGNIFICANT_HAZARD_CATEGORIES,
  // Like Phase 1: starts at once on report (conservative default), stops
  // only if triaged out of scope (not_significant — handled by the engine).
  // An emergency has its own, stricter 24-hour investigate clock instead.
  notForClassifications: ['emergency'],
  completedByEvent: 'investigation_logged',
  source_url: AWAAB_PHASE_2_GUIDANCE_URL,
  source_section: '5.1.1',
};

const WRITTEN_SUMMARY_TO_TENANT: Rule = {
  rule_id: 'written_summary_3wd',
  description: 'Written summary to tenant',
  starts_on_event: 'investigation_logged',
  duration: 3,
  unit: 'working_days',
  appliesToClassifications: ['significant', 'emergency'],
  completedByEvent: 'summary_sent',
  // TODO(HL-005): the exemption ("all works finished within 3 working days,
  // tenant told") is only a flag on made_safe here. HL-005 must validate it
  // before accepting the flag.
  waivedBy: { event: 'made_safe', payloadFlag: 'summary_exempt' },
  source_url: AWAAB_PHASE_2_GUIDANCE_URL,
  source_section: '7',
};

const RELEVANT_SAFETY_WORK: Rule = {
  rule_id: 'make_safe_5wd',
  description: 'Relevant safety work, where a significant hazard is found',
  starts_on_event: 'investigation_logged',
  duration: 5,
  unit: 'working_days',
  appliesToClassifications: ['significant'],
  completedByEvent: 'made_safe',
  source_url: AWAAB_PHASE_2_GUIDANCE_URL,
  source_section: '8',
};

const SPW_BEGIN: Rule = {
  rule_id: 'spw_begin_5wd',
  description: 'Begin supplementary preventative work, or record the steps taken to begin it',
  starts_on_event: 'investigation_logged',
  duration: 5,
  unit: 'working_days',
  appliesToClassifications: ['significant', 'emergency'],
  completedByEvent: ['spw_begun', 'spw_steps_taken'],
  source_url: AWAAB_PHASE_2_GUIDANCE_URL,
  source_section: '8.2',
};

const SPW_BEGIN_BACKSTOP: Rule = {
  rule_id: 'spw_begin_backstop_12w',
  description: 'Supplementary preventative work must begin within 12 weeks (needs legal confirmation)',
  starts_on_event: 'investigation_logged',
  onlyIfEvent: 'spw_steps_taken',
  // 12 weeks = 84 calendar days after the day the investigation concluded
  // (day 0), ending 23:59:59 Europe/London. Counting needs legal confirmation.
  duration: 84,
  unit: 'calendar_days',
  appliesToClassifications: ['significant', 'emergency'],
  completedByEvent: 'spw_begun',
  needsLegalConfirmation: true,
  source_url: AWAAB_PHASE_2_GUIDANCE_URL,
  source_section: '8.2',
};

/**
 * [G1] 8.3: complete the work "within a reasonable time". The law sets no
 * number, so this is a configurable PRODUCT target and must never be shown
 * as a statutory deadline. Replaces Phase 1's
 * `further_works_reasonable_time_provisional` (DECISIONS.md D11).
 */
const SPW_COMPLETE_REASONABLE_TIME: Rule = {
  rule_id: 'spw_complete_reasonable_time',
  description: 'Complete supplementary preventative work within a reasonable time (product target, not a legal deadline)',
  starts_on_event: 'spw_begun',
  duration: 20,
  unit: 'working_days',
  appliesToClassifications: ['significant', 'emergency'],
  isProductTarget: true,
  completedByEvent: ['spw_completed', 'further_works_done'],
  source_url: AWAAB_PHASE_2_GUIDANCE_URL,
  source_section: '8.3',
};

/** Unchanged from Phase 1. */
const TRIAGE_PRODUCT_TARGET: Rule = {
  rule_id: 'triage_target_1wd',
  description: 'Staff should triage within 1 working day (product target, not a legal deadline)',
  starts_on_event: 'awareness',
  duration: 1,
  unit: 'working_days',
  isProductTarget: true,
  completedByEvent: 'classified',
};

export const AWAAB_PHASE_2_RULE_SET: RuleSet = {
  version: 'awaab-phase2-2026-11-30',
  effective_from: '2026-11-30',
  significantCategories: SIGNIFICANT_HAZARD_CATEGORIES,
  rules: [
    EMERGENCY_INVESTIGATE_AND_MAKE_SAFE,
    SIGNIFICANT_INVESTIGATE,
    WRITTEN_SUMMARY_TO_TENANT,
    RELEVANT_SAFETY_WORK,
    SPW_BEGIN,
    SPW_BEGIN_BACKSTOP,
    SPW_COMPLETE_REASONABLE_TIME,
    TRIAGE_PRODUCT_TARGET,
  ],
};
