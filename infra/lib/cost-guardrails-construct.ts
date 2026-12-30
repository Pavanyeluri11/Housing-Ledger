/**
 * Cost guardrails — PRD section 9: "AWS Budget alerts at $10 and $25,
 * created in M0 before any other resource" and "a monthly Bedrock spend
 * alarm" (section 7).
 */
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatchActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import { bedrockModelFor } from './bedrock-model';

export interface CostGuardrailsProps {
  readonly alertEmail: string;
  /** Account-wide budget counting usage before credits. Only one stack per account may set this. */
  readonly includeUsageBeforeCreditsBudget?: boolean;
  /** Budget names are account-wide; a second stack in the account needs a distinct name. */
  readonly budgetName?: string;
}

export class CostGuardrailsConstruct extends Construct {
  constructor(scope: Construct, id: string, props: CostGuardrailsProps) {
    super(scope, id);

    const topic = new sns.Topic(this, 'BudgetAlertsTopic', { topicName: 'housingledger-budget-alerts' });
    topic.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));

    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetName: props.budgetName ?? 'housingledger-monthly',
        budgetLimit: { amount: 25, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        {
          notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 10, thresholdType: 'ABSOLUTE_VALUE' },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }],
        },
        {
          notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 25, thresholdType: 'ABSOLUTE_VALUE' },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }],
        },
      ],
    });

    // PRD section 7: "set a hard monthly Bedrock spend alarm." Bedrock
    // doesn't publish a direct $-cost CloudWatch metric; InputTokenCount/
    // OutputTokenCount against the Haiku 4.5 per-token price is the
    // standard proxy. Thresholds below assume Claude Haiku 4.5 EU pricing
    // and the PRD's "one AI call per photo plus one summary per report"
    // cap — set generously (covering roughly 5,000 photo checks/month at
    // the pilot's 2,000-photo cap, i.e. 2.5x headroom) since this is a
    // guardrail against a runaway bug, not a precise budget line.
    // Bedrock publishes metrics under the ID that was invoked, i.e. the
    // inference profile (e.g. "au.anthropic..."), not the bare model ID.
    // The budget above counts spend AFTER credits, so while promotional
    // credit lasts it stays at $0 and never warns. This one counts real
    // usage before credits, so the owner hears at $10 and $25 a month, well
    // before the credit is used up. Budgets are account-wide (not per
    // region), so only one stack may own this: the London one.
    if (props.includeUsageBeforeCreditsBudget) {
      new budgets.CfnBudget(this, 'UsageBeforeCreditsBudget', {
        budget: {
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetName: 'housingledger-usage-before-credits',
          budgetLimit: { amount: 25, unit: 'USD' },
          costTypes: { includeCredit: false, includeRefund: false },
        },
        notificationsWithSubscribers: [10, 25].map((threshold) => ({
          notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold, thresholdType: 'ABSOLUTE_VALUE' },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }],
        })).concat([
          {
            notification: { notificationType: 'FORECASTED', comparisonOperator: 'GREATER_THAN', threshold: 25, thresholdType: 'ABSOLUTE_VALUE' },
            subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }],
          },
        ]),
      });
    }

    const stack = cdk.Stack.of(this);
    const { metricModelId } = bedrockModelFor(stack.region, stack.account);
    new cloudwatch.Alarm(this, 'BedrockTokenAlarm', {
      metric: new cloudwatch.Metric({
        namespace: 'AWS/Bedrock',
        metricName: 'InputTokenCount',
        dimensionsMap: { ModelId: metricModelId },
        statistic: 'Sum',
        period: cdk.Duration.days(1),
      }),
      threshold: 5_000_000, // ~5M input tokens/day sustained would indicate a runaway loop, not normal pilot usage
      evaluationPeriods: 1,
      alarmDescription: 'Bedrock Haiku 4.5 input token volume far exceeds expected pilot-scale usage — possible runaway AI call loop.',
    }).addAlarmAction(new cloudwatchActions.SnsAction(topic));
  }
}
