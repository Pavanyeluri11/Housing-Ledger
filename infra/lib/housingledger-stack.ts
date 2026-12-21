import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { AuthConstruct } from './auth-construct';
import { DataConstruct } from './data-construct';
import { ApiConstruct } from './api-construct';
import { SchedulingConstruct } from './scheduling-construct';
import { CostGuardrailsConstruct } from './cost-guardrails-construct';
import { FrontendConstruct } from './frontend-construct';

export interface HousingLedgerStackProps extends cdk.StackProps {
  readonly stage: 'dev' | 'prod';
  readonly budgetAlertEmail: string;
  readonly sesFromAddress: string;
  readonly pilotOrgIds?: readonly string[];
}

export class HousingLedgerStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: HousingLedgerStackProps) {
    super(scope, id, props);

    // PRD section 9: budget alerts "created in M0 before any other
    // resource" — listed first in the construct tree to reflect that
    // ordering intent, though CloudFormation itself has no cross-resource
    // creation-order guarantee here (budgets/alarms have no dependency on
    // the resources they monitor).
    new CostGuardrailsConstruct(this, 'CostGuardrails', { alertEmail: props.budgetAlertEmail });

    const auth = new AuthConstruct(this, 'Auth');
    const data = new DataConstruct(this, 'Data', { stage: props.stage });

    new ApiConstruct(this, 'Api', {
      table: data.table,
      uploadBucket: data.uploadBucket,
      tenantPool: auth.tenantPool,
      tenantPoolClient: auth.tenantPoolClient,
      landlordPool: auth.landlordPool,
      landlordPoolClient: auth.landlordPoolClient,
      sesFromAddress: props.sesFromAddress,
    });

    new SchedulingConstruct(this, 'Scheduling', {
      table: data.table,
      sesFromAddress: props.sesFromAddress,
      pilotOrgIds: props.pilotOrgIds ?? [],
    });

    new FrontendConstruct(this, 'Frontend', { stage: props.stage });

    new cdk.CfnOutput(this, 'TenantUserPoolId', { value: auth.tenantPool.userPoolId });
    new cdk.CfnOutput(this, 'TenantUserPoolClientId', { value: auth.tenantPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, 'LandlordUserPoolId', { value: auth.landlordPool.userPoolId });
    new cdk.CfnOutput(this, 'LandlordUserPoolClientId', { value: auth.landlordPoolClient.userPoolClientId });
  }
}
