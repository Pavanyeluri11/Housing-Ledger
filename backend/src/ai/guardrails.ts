/**
 * Guardrails shared by every AI feature (PRD section 7): "Never output
 * words like severity, risk level, 'not serious' or 'significant'. Add a
 * post-filter test that rejects such output."
 *
 * Matching is whole-word (so "majority" doesn't trip "major", and "minority"
 * doesn't trip "minor"), case-insensitive, and multi-word phrases match
 * across any whitespace.
 */

export const BANNED_WORDS: readonly string[] = [
  'severity', 'severe', 'risk level', 'not serious', 'significant', 'significance', 'insignificant',
  'minor', 'major', 'urgent', 'urgently', 'emergency', 'dangerous', 'hazardous', 'critical',
  'serious', 'seriously', 'low risk', 'high risk', 'priority', 'life-threatening',
];

export class AiGuardrailViolationError extends Error {
  constructor(public readonly bannedWord: string, public readonly field: string) {
    super(`AI output field "${field}" contained banned word "${bannedWord}"`);
  }
}

export class AiSchemaValidationError extends Error {}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BANNED_PATTERNS = BANNED_WORDS.map((word) => ({
  word,
  re: new RegExp(`(^|[^a-z0-9-])${escape(word).replace(/ /g, '\\s+')}(?=$|[^a-z0-9-])`, 'i'),
}));

/** Returns the first banned word found in `text`, or undefined. */
export function findBannedWord(text: string): string | undefined {
  return BANNED_PATTERNS.find(({ re }) => re.test(text))?.word;
}

/** Every banned word found in `text`. */
export function findAllBannedWords(text: string): string[] {
  return BANNED_PATTERNS.filter(({ re }) => re.test(text)).map(({ word }) => word);
}

/** Throws AiGuardrailViolationError on the first [field, text] pair containing a banned word. */
export function assertNoBannedWords(fields: ReadonlyArray<readonly [string, string]>): void {
  for (const [field, text] of fields) {
    const banned = findBannedWord(text);
    if (banned) throw new AiGuardrailViolationError(banned, field);
  }
}

export function requireString(r: Record<string, unknown>, key: string, maxWords?: number): string {
  const value = r[key];
  if (typeof value !== 'string' || !value.trim()) throw new AiSchemaValidationError(`${key} must be a non-empty string`);
  if (maxWords !== undefined && value.split(/\s+/).filter(Boolean).length > maxWords) {
    throw new AiSchemaValidationError(`${key} must be ${maxWords} words or fewer`);
  }
  return value.trim();
}

export function requireStringArray(r: Record<string, unknown>, key: string, maxItems: number): string[] {
  const value = r[key];
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new AiSchemaValidationError(`${key} must be an array of strings`);
  }
  if (value.length > maxItems) throw new AiSchemaValidationError(`${key} must have ${maxItems} items or fewer`);
  return value.map((v: string) => v.trim()).filter(Boolean);
}
