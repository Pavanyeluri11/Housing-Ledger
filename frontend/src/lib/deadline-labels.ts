/**
 * HL-001: how a deadline is labelled in the UI. Pure (no React), so the
 * backend test suite can check it: a product target must never be shown
 * with the words "legal deadline".
 */

export interface DeadlineLabelInput {
  readonly isProductTarget: boolean;
  readonly ruleSetVersion?: string | undefined;
  readonly needsLegalConfirmation?: boolean | undefined;
}

export function deadlineKindLabel(d: DeadlineLabelInput): string {
  if (d.isProductTarget) return 'Our own target (not set by law)';
  return d.needsLegalConfirmation ? 'Set by law (our reading, not yet checked by a lawyer)' : 'Set by law';
}

/** "Phase 2 rules" / "Phase 1 rules" from a rule-set version such as awaab-phase2-2026-11-30. */
export function ruleSetLabel(version: string | undefined): string | undefined {
  const m = version ? /^awaab-phase(\d+)-/.exec(version) : null;
  return m ? `Awaab's Law, phase ${m[1]}` : undefined;
}
