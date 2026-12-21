import { describe, it, expect } from 'vitest';
import { validateAndGuardPhotoCheck, AiGuardrailViolationError, AiSchemaValidationError } from '../src/ai/photo-quality-check.js';

function valid(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    photo_id: 'p1',
    role: 'wide',
    usable: true,
    issues: [],
    tenant_tip: 'Good shot, nice and clear.',
    visible_features: ['black spotting', 'peeling paint'],
    ...overrides,
  };
}

describe('validateAndGuardPhotoCheck', () => {
  it('accepts a valid, guardrail-clean response', () => {
    const result = validateAndGuardPhotoCheck(valid());
    expect(result.role).toBe('wide');
    expect(result.usable).toBe(true);
  });

  // --- AC-10: "AI output contains a banned severity word -> Output
  // rejected; nothing is shown to the tenant." ---
  it('AC-10: rejects output containing "severity"', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ tenant_tip: 'High severity mould.' }))).toThrow(AiGuardrailViolationError);
  });

  it('AC-10: rejects output containing "significant"', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ visible_features: ['significant black mould'] }))).toThrow(AiGuardrailViolationError);
  });

  it('AC-10: rejects output containing "not serious"', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ tenant_tip: 'This looks not serious.' }))).toThrow(AiGuardrailViolationError);
  });

  it('AC-10: rejects output containing "risk level"', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ tenant_tip: 'Low risk level here.' }))).toThrow(AiGuardrailViolationError);
  });

  it('is case-insensitive when scanning for banned words', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ tenant_tip: 'SEVERITY is high' }))).toThrow(AiGuardrailViolationError);
  });

  it('scans visible_features array elements individually', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ visible_features: ['fine', 'urgent repair needed'] }))).toThrow(
      AiGuardrailViolationError,
    );
  });

  it('rejects an invalid role value', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ role: 'close-up-ish' }))).toThrow(AiSchemaValidationError);
  });

  it('rejects a non-boolean usable field', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ usable: 'yes' }))).toThrow(AiSchemaValidationError);
  });

  it('rejects an unrecognised issue code', () => {
    expect(() => validateAndGuardPhotoCheck(valid({ issues: ['smells_bad'] }))).toThrow(AiSchemaValidationError);
  });

  it('rejects a tenant_tip over 20 words', () => {
    const longTip = Array.from({ length: 21 }, () => 'word').join(' ');
    expect(() => validateAndGuardPhotoCheck(valid({ tenant_tip: longTip }))).toThrow(AiSchemaValidationError);
  });

  it('accepts a tenant_tip of exactly 20 words', () => {
    const tip = Array.from({ length: 20 }, () => 'word').join(' ');
    expect(() => validateAndGuardPhotoCheck(valid({ tenant_tip: tip }))).not.toThrow();
  });

  it('accepts the person_visible issue without rejecting (nudge, not a block)', () => {
    const result = validateAndGuardPhotoCheck(valid({ issues: ['person_visible'] }));
    expect(result.issues).toContain('person_visible');
  });

  it('rejects a completely malformed (non-object) response', () => {
    expect(() => validateAndGuardPhotoCheck('not json')).toThrow(AiSchemaValidationError);
    expect(() => validateAndGuardPhotoCheck(null)).toThrow(AiSchemaValidationError);
    expect(() => validateAndGuardPhotoCheck(42)).toThrow(AiSchemaValidationError);
  });

  it('rejects a response missing a required field', () => {
    const { photo_id, ...withoutId } = valid();
    void photo_id;
    expect(() => validateAndGuardPhotoCheck(withoutId)).toThrow(AiSchemaValidationError);
  });
});
