/**
 * Scheduled Lambda targets for the compliance clock's deadline
 * warnings/due-checks (services/scheduler.ts's EventBridge Scheduler
 * one-offs target this) and the daily auto-close sweep.
 */
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Table } from 'aws-cdk-lib/aws-dynamodb';
import { makeFunction } from './lambda-factory';

export interface SchedulingConstructProps {
  readonly table: Table;
  readonly sesFromAddress: string;
  /** Known pilot-scale org ids for the auto-close sweep (DECISIONS.md: no table-wide org enumeration mechanism yet at this scale). */
  readonly pilotOrgIds: readonly string[];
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
      environment: commonEnv,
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
