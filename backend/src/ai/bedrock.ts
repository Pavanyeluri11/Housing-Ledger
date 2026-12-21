/**
 * Shared Bedrock invocation for every AI feature (PRD section 7).
 *
 * The model ID comes from the BEDROCK_MODEL_ID environment variable, which
 * infra sets per deploy region (infra/lib/bedrock-model.ts). Haiku 4.5 can
 * only be invoked through a geographic inference profile ("eu.", "au.",
 * "us.", ...), and a profile ID is only valid when called from a region in
 * that geography: the "eu." profile is rejected outright from Sydney. The
 * default below is the PRD's target deployment (eu-west-2).
 */
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';

export const DEFAULT_BEDROCK_MODEL_ID = 'eu.anthropic.claude-haiku-4-5-20251001-v1:0';

export function bedrockModelId(): string {
  return process.env['BEDROCK_MODEL_ID'] || DEFAULT_BEDROCK_MODEL_ID;
}

/** Claude on Bedrock accepts these image types only; HEIC must be skipped, not sent. */
export const AI_SUPPORTED_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
/** Bedrock's per-image limit for Anthropic models (3.75 MB of raw bytes). */
export const AI_MAX_IMAGE_BYTES = 3_750_000;

export type ClaudeContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly source: { readonly type: 'base64'; readonly media_type: string; readonly data: string } };

export interface InvokeClaudeInput {
  readonly system: string;
  readonly content: readonly ClaudeContentBlock[];
  readonly maxTokens: number;
  readonly timeoutMs: number;
  readonly client?: BedrockRuntimeClient;
}

let sharedClient: BedrockRuntimeClient | undefined;

/** Sends one message and returns the model's text output. Throws on timeout (AbortError) or any model error. */
export async function invokeClaude(input: InvokeClaudeInput): Promise<string> {
  const client = input.client ?? (sharedClient ??= new BedrockRuntimeClient({}));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs);
  try {
    const response = await client.send(
      new InvokeModelCommand({
        modelId: bedrockModelId(),
        contentType: 'application/json',
        body: JSON.stringify({
          anthropic_version: 'bedrock-2023-05-31',
          max_tokens: input.maxTokens,
          system: input.system,
          messages: [{ role: 'user', content: input.content }],
        }),
      }),
      { abortSignal: controller.signal },
    );
    const payload = JSON.parse(new TextDecoder().decode(response.body)) as { content: Array<{ text?: string }> };
    return payload.content[0]?.text ?? '';
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Parses the model's JSON reply. Models sometimes wrap JSON in a ```json
 * fence despite instructions; strip one if present rather than rejecting
 * an otherwise valid answer.
 */
export function parseModelJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return JSON.parse(fenced ? fenced[1]! : trimmed);
}

/** Maps any failure from invoke/parse/validate onto the ai_skipped reason vocabulary. */
export function skipReason(err: unknown, guardrailError: new (...args: never[]) => Error, schemaError: new (...args: never[]) => Error): string {
  if (err instanceof guardrailError) return `guardrail_violation: ${err.message}`;
  if (err instanceof schemaError) return `schema_violation: ${err.message}`;
  if (err instanceof SyntaxError) return 'schema_violation: response was not valid JSON';
  if (err instanceof Error && err.name === 'AbortError') return 'timeout';
  return 'model_error';
}
