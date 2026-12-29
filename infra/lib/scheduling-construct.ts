/**
 * Scheduled Lambda targets for the compliance clock's deadline
 * warnings/due-checks (services/scheduler.ts's EventBridge Scheduler
 * one-offs target this), the daily auto-close sweep, and the daily hash
 * anchor sweep (HL-009).
 */
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Table } from 'aws-cdk-lib/aws-dynamodb';
import type { Bucket } from 'aws-cdk-lib/aws-s3';
import type { UserPool } from 'aws-cdk-lib/aws-cognito';
import { makeFunction } from './lambda-factory';

export interface SchedulingConstructProps {
  readonly table: Table;
  readonly sesFromAddress: string;
  /** Staff emails are looked up here when the USER record has none (access tokens carry no email claim). */
  readonly landlordPool: UserPool;
  /** Optional extra org ids passed in the sweeps' EventBridge input. The sweeps already process every org on the GSI2 ORGLIST index (DECISIONS.md D20); these are merged in, de-duplicated. */
  readonly pilotOrgIds: readonly string[];
  /** HL-009: the separate Object Lock bucket the daily anchor sweep writes to — never the upload bucket. */
  readonly anchorBucket: Bucket;
}

export class SchedulingConstruct extends Construct {
  /** ARN of the Lambda EventBridge Scheduler's one-off deadline-warning fires target — read by services/scheduler.ts via the DEADLINE_WARNING_FN_ARN env var on every handler that calls scheduleDeadlineWarnings. */
  public readonly deadlineWarningFnArn: string;
  public readonly schedulerRoleArn: string;

  constructor(scope: Construct, id: string, props: SchedulingConstructProps) {
    super(scope, id);

    const commonEnv = { TABLE_NAME: props.table.tableName, SES_FROM_ADDRESS: props.sesFromAddress };

    const deadlineWarningFn = makeFunction(this, 'DeadlineWarningFn', {
      entry: 'handlers/deadline-warning-tick.ts',
      environment: { ...commonEnv, LANDLORD_POOL_ID: props.landlordPool.userPoolId },
      timeout: cdk.Duration.seconds(15),
    });
    this.grantLedgerWrite(deadlineWarningFn, props.table);
    deadlineWarningFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ses:SendEmail'],
        resources: ['*'],
        conditions: { StringEquals: { 'ses:FromAddress': props.sesFromAddress } },
      }),
    );
    deadlineWarningFn.addToRolePolicy(
      new iam.PolicyStatement({ actions: ['cognito-idp:ListUsers'], resources: [props.landlordPool.userPoolArn] }),
    );
    this.deadlineWarningFnArn = deadlineWarningFn.functionArn;

    // The IAM role EventBridge Scheduler itself assumes to invoke
    // deadlineWarningFn — distinct from the Lambda's own execution role.
    const schedulerInvocationRole = new iam.Role(this, 'SchedulerInvocationRole', {
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com'),
    });
    deadlineWarningFn.grantInvoke(schedulerInvocationRole);
    this.schedulerRoleArn = schedulerInvocationRole.roleArn;

    // Daily sweep for "resolved -> closed after 10 working days of no
    // tenant response" (PRD section 8's case-states table).
    const autoCloseFn = makeFunction(this, 'AutoCloseSweepFn', {
      entry: 'handlers/auto-close-sweep.ts',
      environment: commonEnv,
      timeout: cdk.Duration.minutes(5),
    });
    this.grantLedgerWrite(autoCloseFn, props.table);

    new events.Rule(this, 'AutoCloseSweepSchedule', {
      // 06:00 UTC daily — ahead of the UK staff working day, so any
      // auto-closures from overnight are visible as soon as staff log in.
      schedule: events.Schedule.cron({ minute: '0', hour: '6' }),
      targets: [
        new targets.LambdaFunction(autoCloseFn, {
          event: events.RuleTargetInput.fromObject({ orgIds: props.pilotOrgIds }),
        }),
      ],
    });

    // HL-009: daily hash anchoring outside the main data store. Read-only
    // against the ledger table (it only reads each case's current chain
    // tail — `appendCaseEvent()` remains the sole ledger writer), so this
    // Lambda gets READ_ACTIONS on the table (index/* covers the GSI2 org
    // list, D20) and write access to the
    // SEPARATE anchor bucket only, never the upload bucket.
    const dailyAnchorFn = makeFunction(this, 'DailyAnchorSweepFn', {
      entry: 'handlers/daily-anchor-sweep.ts',
      environment: { TABLE_NAME: props.table.tableName, ANCHOR_BUCKET: props.anchorBucket.bucketName },
      timeout: cdk.Duration.minutes(5),
    });
    dailyAnchorFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:BatchGetItem'],
        resources: [props.table.tableArn, `${props.table.tableArn}/index/*`],
      }),
    );
    props.anchorBucket.grantPut(dailyAnchorFn);

    new events.Rule(this, 'DailyAnchorSweepSchedule', {
      // 07:00 UTC — after the auto-close sweep (06:00), so a case closed
      // overnight is anchored in its post-close state the same day.
      schedule: events.Schedule.cron({ minute: '0', hour: '7' }),
      targets: [
        new targets.LambdaFunction(dailyAnchorFn, {
          event: events.RuleTargetInput.fromObject({ orgIds: props.pilotOrgIds }),
        }),
      ],
    });
  }

  private grantLedgerWrite(fn: import('aws-cdk-lib/aws-lambda-nodejs').NodejsFunction, table: Table): void {
    // Same "no UpdateItem/DeleteItem" discipline as api-construct.ts's
    // applyTableGrant — duplicated here deliberately rather than shared,
    // since these two constructs are not otherwise coupled and a shared
    // helper would create an import cycle risk between infra modules for
    // no real benefit at this scale.
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:BatchGetItem', 'dynamodb:PutItem', 'dynamodb:TransactWriteItems'],
        resources: [table.tableArn, `${table.tableArn}/index/*`],
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        actions: ['dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:DeleteTable', 'dynamodb:UpdateTable'],
        resources: [table.tableArn, `${table.tableArn}/index/*`],
      }),
    );
  }
}
