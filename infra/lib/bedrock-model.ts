/**
 * Picks the Bedrock geographic inference profile for the deploy region.
 *
 * Claude Haiku 4.5 is invoked through a cross-region inference profile, and
 * a profile ID only works when called from a region inside its geography.
 * The original code hard-coded the "eu." profile, which Bedrock rejects with
 * "The provided model identifier is invalid" when called from
 * ap-southeast-2 — so every AI call in the Sydney rehearsal stack failed.
 *
 * Data residency (DECISIONS.md D4): the profile keeps inference inside the
 * same geography as the stack. "au." routes only between Sydney and
 * Melbourne; "eu." only between EU regions. The UK GDPR guard in
 * bin/app.ts still prevents real tenant data reaching a non-UK stack.
 */
const MODEL = 'anthropic.claude-haiku-4-5-20251001-v1:0';

const PREFIX_BY_REGION: Array<[RegExp, string]> = [
  [/^ap-southeast-(2|4)$/, 'au'],
  [/^eu-/, 'eu'],
  [/^us-/, 'us'],
  [/^ca-/, 'us'],
  [/^ap-northeast-1$|^ap-northeast-3$/, 'jp'],
  [/^ap-/, 'apac'],
];

export interface BedrockModelConfig {
  /** Value for the Lambda BEDROCK_MODEL_ID env var. */
  readonly modelId: string;
  /** Inference profile ARN to allow in IAM. */
  readonly profileArn: string;
  /** Foundation-model ARN pattern the profile may route to. */
  readonly foundationModelArn: string;
  /** ModelId dimension Bedrock publishes CloudWatch token metrics under. */
  readonly metricModelId: string;
}

export function bedrockModelFor(region: string, account: string): BedrockModelConfig {
  const prefix = PREFIX_BY_REGION.find(([re]) => re.test(region))?.[1];
  if (!prefix) throw new Error(`No Bedrock inference profile mapping for region "${region}" (infra/lib/bedrock-model.ts)`);
  const modelId = `${prefix}.${MODEL}`;
  return {
    modelId,
    profileArn: `arn:aws:bedrock:${region}:${account}:inference-profile/${modelId}`,
    // The profile fans out to the foundation model in any region of its
    // geography; IAM must allow the foundation model ARN in each of them.
    foundationModelArn: `arn:aws:bedrock:*::foundation-model/${MODEL}`,
    metricModelId: modelId,
  };
}
