#!/usr/bin/env node
/**
 * HousingLedger CDK app entry point.
 *
 * PRD section 1: "Region: AWS eu-west-2 (London) for all resources."
 *
 * IMPORTANT, carried over from prior investigation of this AWS account:
 * the account currently in use (via the "new AWS experience" / Builder ID
 * project model) is hard-locked to ap-southeast-2 (Sydney) by an
 * account-level service control policy, and that policy's constraint is
 * NOT something eu-west-2 can be requested around — the new-experience
 * model only ever offers us-east-2, eu-north-1 (Stockholm), or
 * ap-southeast-2 depending on contact-address country, and NONE of those
 * three is eu-west-2. Getting to eu-west-2 requires either a traditional
 * (non-social-login) AWS account, or activating advanced features on this
 * one (which does not retroactively move this project; it only opens up
 * region choice for NEW resources via a full AWS Organizations member
 * account). See docs/BLOCKER-region.md for the full account-level
 * investigation; this file only encodes the resulting GUARD, not a
 * workaround.
 *
 * `cdk deploy` therefore refuses by default unless the resolved AWS region
 * is actually eu-west-2, or the operator explicitly accepts a different
 * region for FAKE-DATA-ONLY purposes via `-c allowNonUkRegion=true`. UK
 * resident/health data must never go into a non-UK region without a
 * completed transfer-risk assessment (PRD section 10: UK GDPR).
 */
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { HousingLedgerStack } from '../lib/housingledger-stack';

const app = new cdk.App();

const stage = (app.node.tryGetContext('stage') as string | undefined) ?? 'dev';
if (stage !== 'dev' && stage !== 'prod') {
  throw new Error(`stage must be "dev" or "prod", got "${stage}"`);
}

const region =
  (app.node.tryGetContext('region') as string | undefined) ??
  process.env['CDK_DEFAULT_REGION'] ??
  'eu-west-2';

const UK_REGIONS = new Set(['eu-west-2']);
const allowNonUk = app.node.tryGetContext('allowNonUkRegion') === 'true';
if (!UK_REGIONS.has(region) && !allowNonUk) {
  throw new Error(
    `Region "${region}" is outside the UK. HousingLedger stores tenant health-risk flags and ` +
      'housing hazard evidence, which is personal (and in part special-category) data under UK ' +
      'GDPR; deploying elsewhere is a restricted international transfer needing a transfer ' +
      'mechanism and risk assessment first. See docs/BLOCKER-region.md. To proceed anyway with ' +
      'FAKE DATA ONLY (e.g. to rehearse the infrastructure), pass -c allowNonUkRegion=true.',
  );
}

const budgetAlertEmail = app.node.tryGetContext('budgetAlertEmail') as string | undefined;
if (!budgetAlertEmail) {
  throw new Error('budgetAlertEmail context value is required: cdk deploy -c budgetAlertEmail=you@example.com');
}

const sesFromAddress = (app.node.tryGetContext('sesFromAddress') as string | undefined) ?? budgetAlertEmail;

const pilotOrgIdsRaw = app.node.tryGetContext('pilotOrgIds') as string | undefined;
const pilotOrgIds = pilotOrgIdsRaw ? pilotOrgIdsRaw.split(',').map((s) => s.trim()) : [];

// D22: the NAME of the Secrets Manager secret with the Google OAuth client
// (never its values). Unset = email + password only.
const googleOAuthSecretName = app.node.tryGetContext('googleOAuthSecret') as string | undefined;

new HousingLedgerStack(app, `HousingLedger-${stage}`, {
  env: { account: process.env['CDK_DEFAULT_ACCOUNT'], region },
  stage: stage as 'dev' | 'prod',
  budgetAlertEmail,
  sesFromAddress,
  pilotOrgIds,
  ...(googleOAuthSecretName ? { googleOAuthSecretName } : {}),
  tags: { Project: 'HousingLedger', Stage: stage, DataClassification: stage === 'dev' ? 'fake-data-only' : 'real-data' },
  description: `HousingLedger ${stage} stack — tenant hazard reporting and Awaab's Law deadline tracking`,
});

app.synth();
