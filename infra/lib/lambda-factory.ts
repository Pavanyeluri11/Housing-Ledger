/**
 * Shared Lambda function factory. Keeps runtime/architecture/bundling
 * settings consistent across every handler, and centralises the common
 * environment variables (TABLE_NAME, UPLOAD_BUCKET) every handler needs.
 */
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as path from 'path';
import * as logs from 'aws-cdk-lib/aws-logs';

const BACKEND_SRC = path.join(__dirname, '..', '..', 'backend', 'src');

export interface MakeFunctionProps {
  /** Path to the handler file relative to backend/src, e.g. "handlers/submit-report.ts". */
  readonly entry: string;
  readonly environment?: Record<string, string>;
  readonly timeout?: cdk.Duration;
  readonly memorySize?: number;
}

export function makeFunction(scope: Construct, id: string, props: MakeFunctionProps): nodejs.NodejsFunction {
  return new nodejs.NodejsFunction(scope, id, {
    entry: path.join(BACKEND_SRC, props.entry),
    handler: 'handler',
    // Current GA LTS runtime (DECISIONS.md D2); nodejs26.x is still
    // public preview and explicitly excluded from production use per
    // AWS's own guidance.
    runtime: lambda.Runtime.NODEJS_22_X,
    architecture: lambda.Architecture.ARM_64, // better price-performance than x86_64 for Node Lambdas
    timeout: props.timeout ?? cdk.Duration.seconds(10),
    memorySize: props.memorySize ?? 256,
    environment: props.environment ?? {},
    logRetention: logs.RetentionDays.TWO_WEEKS, // PRD section 11: "14-day log retention"
    bundling: {
      // CJS, not ESM: @smithy/node-http-handler (used internally by every
      // AWS SDK v3 client) does a dynamic `require('node:https')` that
      // esbuild cannot statically resolve when bundling to ESM, producing
      // a hard runtime failure on EVERY cold start ("Dynamic require of
      // 'node:https' is not supported") before any application code
      // even runs. Found by live-testing the first ap-southeast-2
      // deployment against a real Cognito-authenticated request — this
      // is not a theoretical concern. CJS has no such restriction on
      // requiring Node built-ins, so it is the correct target for Lambda
      // code with no browser constraint, not a workaround.
      format: nodejs.OutputFormat.CJS,
      target: 'node22',
      sourceMap: true,
      // Bundling the AWS SDK v3 clients in explicitly (rather than
      // relying on the Lambda-provided SDK, which tracks a moving
      // version AWS controls) so handler behaviour is pinned to the
      // exact SDK version tested against.
      externalModules: [],
    },
  });
}
