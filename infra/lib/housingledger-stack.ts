import * as cdk from 'aws-cdk-lib';
import * as ses from 'aws-cdk-lib/aws-ses';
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
  /** D22: Secrets Manager secret name for the Google OAuth client. Unset = no Google sign-in. */
  readonly googleOAuthSecretName?: string;
}

export class HousingLedgerStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: HousingLedgerStackProps) {
    super(scope, id, props);

    // PRD section 9: budget alerts "created in M0 before any other
    // resource" — listed first in the construct tree to reflect that
    // ordering intent, though CloudFormation itself has no cross-resource
    // creation-order guarantee here (budgets/alarms have no dependency on
    // the resources they monitor).
    // Budgets are account-wide. The London stack owns the budgets; the Sydney
    // rehearsal stack keeps its existing one until it is removed.
    const isSydney = this.region === 'ap-southeast-2';
    new CostGuardrailsConstruct(this, 'CostGuardrails', {
      alertEmail: props.budgetAlertEmail,
      includeUsageBeforeCreditsBudget: !isSydney,
      ...(isSydney ? {} : { budgetName: `housingledger-monthly-${this.region}` }),
    });

    // HL-016: the SES sender identity. Creating it makes AWS email the
    // address a one-time verification link; nothing sends until the owner
    // clicks it. While the account is in the SES sandbox, every RECIPIENT
    // must be verified too (README "Email (SES)").
    new ses.EmailIdentity(this, 'SesSenderIdentity', { identity: ses.Identity.email(props.sesFromAddress) });

    const frontend = new FrontendConstruct(this, 'Frontend', { stage: props.stage });
    const siteUrl = `https://${frontend.distribution.distributionDomainName}`;

    const auth = new AuthConstruct(this, 'Auth', {
      stage: props.stage,
      siteUrl,
      ...(props.googleOAuthSecretName ? { googleOAuthSecretName: props.googleOAuthSecretName } : {}),
    });
    const data = new DataConstruct(this, 'Data', { stage: props.stage });

    new ApiConstruct(this, 'Api', {
      siteUrl,
      table: data.table,
      uploadBucket: data.uploadBucket,
      anchorBucket: data.anchorBucket,
      tenantPool: auth.tenantPool,
      tenantPoolClient: auth.tenantPoolClient,
      landlordPool: auth.landlordPool,
      landlordPoolClient: auth.landlordPoolClient,
      sesFromAddress: props.sesFromAddress,
    });

    new SchedulingConstruct(this, 'Scheduling', {
      table: data.table,
      sesFromAddress: props.sesFromAddress,
      landlordPool: auth.landlordPool,
      pilotOrgIds: props.pilotOrgIds ?? [],
      anchorBucket: data.anchorBucket,
    });

    new cdk.CfnOutput(this, 'TenantUserPoolId', { value: auth.tenantPool.userPoolId });
    new cdk.CfnOutput(this, 'TenantUserPoolClientId', { value: auth.tenantPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, 'LandlordUserPoolId', { value: auth.landlordPool.userPoolId });
    new cdk.CfnOutput(this, 'LandlordUserPoolClientId', { value: auth.landlordPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, 'TenantOAuthDomain', { value: auth.tenantOAuth.host });
    new cdk.CfnOutput(this, 'LandlordOAuthDomain', { value: auth.landlordOAuth.host });
    new cdk.CfnOutput(this, 'GoogleSignIn', { value: props.googleOAuthSecretName ? 'enabled' : 'disabled' });
  }
}
