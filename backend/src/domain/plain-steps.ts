/**
 * Plain-English names for each deadline (DECISIONS.md D24). Pure, and shared:
 * the screens (frontend imports this file), the emails and the evidence pack
 * PDF all use it, so a step is called the same thing everywhere.
 *
 * The rule sets keep their precise legal descriptions (`Rule.description`),
 * which are stored with each deadline and kept for the record. This file only
 * changes what people read. Each entry is keyed by `rule_id`.
 *
 * Written for an average reader: no "hazard classification", "supplementary
 * preventative work", "HHSRS", "working days" or section numbers.
 */

export interface PlainStep {
  /** What the landlord must do, for staff and the PDF. */
  readonly staff: string;
  /** The same step from the tenant's side. */
  readonly tenant: string;
  /** One short line on how long they have, in everyday words. */
  readonly timeAllowed: string;
}

const STEPS: Readonly<Record<string, PlainStep>> = {
  emergency_24h: {
    staff: 'Check the problem and make the home safe',
    tenant: 'Check the problem and make your home safe',
    timeAllowed: 'Within 24 hours',
  },
  significant_investigate_10wd: {
    staff: 'Come and check the problem',
    tenant: 'Come and check the problem',
    timeAllowed: 'Within 10 working days (weekdays, not bank holidays)',
  },
  written_summary_3wd: {
    staff: 'Send the tenant a letter saying what was found',
    tenant: 'Send you a letter saying what they found',
    timeAllowed: 'Within 3 working days of the check',
  },
  make_safe_5wd: {
    staff: 'Do the repairs needed to make the home safe',
    tenant: 'Do the repairs needed to make your home safe',
    timeAllowed: 'Within 5 working days of the check',
  },
  spw_begin_5wd: {
    staff: 'Start the work to stop the problem coming back',
    tenant: 'Start the work to stop the problem coming back',
    timeAllowed: 'Within 5 working days of the check',
  },
  spw_begin_backstop_12w: {
    staff: 'Start the work to stop it coming back, at the latest',
    tenant: 'Start the work to stop it coming back, at the latest',
    timeAllowed: 'Within 12 weeks of the check',
  },
  spw_complete_reasonable_time: {
    staff: 'Finish the work to stop it coming back',
    tenant: 'Finish the work to stop it coming back',
    timeAllowed: 'Within a reasonable time',
  },
  further_works_reasonable_time_provisional: {
    staff: 'Finish the rest of the repairs',
    tenant: 'Finish the rest of the repairs',
    timeAllowed: 'Within a reasonable time',
  },
  triage_target_1wd: {
    staff: 'Look at the report and decide how serious it is',
    tenant: 'Look at your report and decide how serious it is',
    timeAllowed: 'Within 1 working day (our own target)',
  },
};

/** Plain wording for a deadline. Falls back to the stored description for an unknown rule. */
export function plainStep(ruleId: string, fallbackDescription: string): PlainStep {
  const base = ruleId.split('__')[0]!; // repeat investigations add "__<seq>"
  const step = STEPS[base];
  if (step) return step;
  const cleaned = fallbackDescription.replace(/\s*\((product target|needs legal confirmation)[^)]*\)\s*$/i, '');
  return { staff: cleaned, tenant: cleaned, timeAllowed: '' };
}

/**
 * Plain names for how serious a problem is. The stored values stay
 * `emergency` / `significant` / `not_significant`.
 */
export const SERIOUSNESS: Readonly<Record<string, { staff: string; tenant: string; short: string }>> = {
  emergency: { staff: 'Emergency: make safe within 24 hours', tenant: 'an emergency', short: 'Emergency' },
  significant: { staff: 'Serious: a risk to health or safety', tenant: 'serious', short: 'Serious' },
  not_significant: { staff: 'Not serious: a normal repair', tenant: 'a normal repair', short: 'Normal repair' },
};
