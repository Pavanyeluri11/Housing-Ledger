/**
 * AI-assisted intake — PRD section 7. The AI improves report quality; it
 * NEVER classifies, prioritises, or judges hazard severity. Landlord staff
 * make every one of those decisions (enforced by the guardrail banned-word
 * filter in ai/guardrails.ts, and by this module simply never emitting a
 * severity field in its output type at all).
 *
 * Model: Claude Haiku 4.5 via the geographic inference profile matching the
 * deploy region (ai/bedrock.ts, DECISIONS.md D4).
 */
import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { createHash } from 'node:crypto';
import { AI_MAX_IMAGE_BYTES, AI_SUPPORTED_IMAGE_TYPES, bedrockModelId, invokeClaude, parseModelJson, skipReason } from './bedrock.js';
import { AiGuardrailViolationError, AiSchemaValidationError, assertNoBannedWords } from './guardrails.js';

export { AiGuardrailViolationError, AiSchemaValidationError } from './guardrails.js';

const BEDROCK_TIMEOUT_MS = 10_000; // PRD section 7: "If the AI fails or times out (after 10 seconds), the report is still accepted and the AI step is skipped."

// PRD section 7's exact output contract.
export interface PhotoQualityCheck {
  readonly photo_id: string;
  readonly role: 'wide' | 'closeup' | 'source' | 'other';
  readonly usable: boolean;
  readonly issues: readonly ('too_dark' | 'blurry' | 'no_context' | 'person_visible')[];
  readonly tenant_tip: string; // "20 words or fewer, plain English"
  readonly visible_features: readonly string[];
}

const VALID_ROLES = new Set(['wide', 'closeup', 'source', 'other']);
const VALID_ISSUES = new Set(['too_dark', 'blurry', 'no_context', 'person_visible']);

/** Validates a parsed AI response against the schema and the banned-word guardrail. Throws on any violation — callers treat that identically to a timeout (ai_skipped). */
export function validateAndGuardPhotoCheck(raw: unknown): PhotoQualityCheck {
  if (typeof raw !== 'object' || raw === null) throw new AiSchemaValidationError('response is not an object');
  const r = raw as Record<string, unknown>;

  if (typeof r['photo_id'] !== 'string') throw new AiSchemaValidationError('photo_id must be a string');
  if (!VALID_ROLES.has(r['role'] as string)) throw new AiSchemaValidationError(`role must be one of ${[...VALID_ROLES].join(', ')}`);
  if (typeof r['usable'] !== 'boolean') throw new AiSchemaValidationError('usable must be a boolean');
  if (!Array.isArray(r['issues']) || !r['issues'].every((i) => VALID_ISSUES.has(i))) {
    throw new AiSchemaValidationError('issues must be an array of recognised issue codes');
  }
  if (typeof r['tenant_tip'] !== 'string') throw new AiSchemaValidationError('tenant_tip must be a string');
  if (r['tenant_tip'].split(/\s+/).filter(Boolean).length > 20) {
    throw new AiSchemaValidationError('tenant_tip must be 20 words or fewer');
  }
  if (!Array.isArray(r['visible_features']) || !r['visible_features'].every((f) => typeof f === 'string')) {
    throw new AiSchemaValidationError('visible_features must be an array of strings');
  }

  const checked: PhotoQualityCheck = {
    photo_id: r['photo_id'] as string,
    role: r['role'] as PhotoQualityCheck['role'],
    usable: r['usable'] as boolean,
    issues: r['issues'] as PhotoQualityCheck['issues'],
    tenant_tip: r['tenant_tip'] as string,
    visible_features: r['visible_features'] as readonly string[],
  };

  assertNoBannedWords([
    ['tenant_tip', checked.tenant_tip],
    ...checked.visible_features.map((f, i) => [`visible_features[${i}]`, f] as [string, string]),
  ]);

  return checked;
}

export interface AiCallOutcome {
  readonly skipped: boolean;
  readonly result?: PhotoQualityCheck;
  readonly reason?: string;
  readonly modelId: string;
  readonly promptVersion: string;
  readonly inputHash: string; // PRD section 7: "Log the model ID, prompt version and input hashes in the ledger event"
}

const PROMPT_VERSION = 'photo-quality-v1';

const SYSTEM_PROMPT = [
  'You inspect a photo submitted with a UK social housing hazard report.',
  'Return ONLY a JSON object matching this exact shape, no other text:',
  '{"photo_id":string,"role":"wide"|"closeup"|"source"|"other","usable":boolean,',
  '"issues":("too_dark"|"blurry"|"no_context"|"person_visible")[],',
  '"tenant_tip":string (<=20 words, plain English),"visible_features":string[]}',
  'NEVER use words describing severity, risk, or how serious something is.',
  'You are checking PHOTO QUALITY ONLY — never judge the hazard itself.',
  'If a person is visible, add "person_visible" to issues (do not block submission).',
].join(' ');

/**
 * Runs the photo-quality check. Never throws for a model failure/timeout —
 * returns `{ skipped: true, reason }` instead, which the caller writes as
 * an `ai_skipped` ledger event (AC-09). Guardrail/schema violations are
 * ALSO treated as a skip (AC-10: "Output rejected; nothing is shown to the
 * tenant") rather than surfaced to the user.
 */
export async function checkPhotoQuality(
  photoId: string,
  imageBase64: string,
  mimeType: string,
  client?: BedrockRuntimeClient,
): Promise<AiCallOutcome> {
  const inputHash = createHash('sha256').update(imageBase64).digest('hex');
  const base = { modelId: bedrockModelId(), promptVersion: PROMPT_VERSION, inputHash };

  // Claude cannot read HEIC, and Bedrock rejects images over its size cap.
  // Skip up front rather than paying for a guaranteed failure.
  if (!AI_SUPPORTED_IMAGE_TYPES.has(mimeType)) return { ...base, skipped: true, reason: `unsupported_image_type: ${mimeType}` };
  if (Buffer.byteLength(imageBase64, 'base64') > AI_MAX_IMAGE_BYTES) return { ...base, skipped: true, reason: 'image_too_large' };

  try {
    const text = await invokeClaude({
      system: SYSTEM_PROMPT,
      content: [
        { type: 'image', source: { type: 'base64', media_type: mimeType, data: imageBase64 } },
        { type: 'text', text: `photo_id: ${photoId}` },
      ],
      maxTokens: 512,
      timeoutMs: BEDROCK_TIMEOUT_MS,
      ...(client ? { client } : {}),
    });
    const checked = validateAndGuardPhotoCheck(parseModelJson(text));
    return { ...base, skipped: false, result: checked };
  } catch (err) {
    return { ...base, skipped: true, reason: skipReason(err, AiGuardrailViolationError, AiSchemaValidationError) };
  }
}
