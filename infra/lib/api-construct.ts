/**
 * HTTP API Gateway + every Lambda route + least-privilege IAM.
 *
 * PRD section 10 "Security": "Grant least-privilege IAM per Lambda. No
 * role may delete or update ledger items." Concretely: every handler's
 * DynamoDB grant is built from an explicit action allowlist
 * (LEDGER_SAFE_ACTIONS) rather than CDK's broad `grantReadWriteData`
 * helper, which would include UpdateItem and DeleteItem — exactly the two
 * actions the PRD says no role may hold.
 */
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as authorizers from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import type { Table } from 'aws-cdk-lib/aws-dynamodb';
import type { Bucket } from 'aws-cdk-lib/aws-s3';
import type { UserPool, UserPoolClient } from 'aws-cdk-lib/aws-cognito';
import { makeFunction } from './lambda-factory';
import { bedrockModelFor } from './bedrock-model';

export interface ApiConstructProps {
  readonly table: Table;
  readonly uploadBucket: Bucket;
  /** HL-009 anchors; HL-008's evidence-pack export reads them (read-only). */
  readonly anchorBucket: Bucket;
  readonly tenantPool: UserPool;
  readonly tenantPoolClient: UserPoolClient;
  readonly landlordPool: UserPool;
  readonly landlordPoolClient: UserPoolClient;
  readonly sesFromAddress: string;
  /** The staff site, for links in notification emails (HL-016). */
  readonly siteUrl: string;
}

type TableGrant = 'read' | 'write' | 'readwrite' | 'none';
type BucketGrant = 'read' | 'write' | 'readwrite' | 'none';

/**
 * DynamoDB data-plane actions a ledger-writing handler may hold.
 * Deliberately EXCLUDES UpdateItem and DeleteItem on every grant this
 * construct issues — PRD section 8: "The app's IAM role cannot update or
 * delete ledger items." PutItem remains allowed because the hash chain's
 * own `attribute_not_exists(PK)` ConditionExpression (enforced in
 * backend/src/db/case-store.ts) is what actually prevents an overwrite;
 * IAM cannot distinguish a conditional-create PutItem from an overwriting
 * one since both are the same IAM action, so IAM's job here is narrowing
 * to "no update, no delete" at the action level, with the
 * overwrite-prevention discipline itself living in application code.
 */
const WRITE_ACTIONS = ['dynamodb:PutItem', 'dynamodb:BatchWriteItem', 'dynamodb:TransactWriteItems'];
const READ_ACTIONS = ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:BatchGetItem'];

export class ApiConstruct extends Construct {
  public readonly httpApi: apigwv2.HttpApi;
  private readonly table: Table;
  private readonly uploadBucket: Bucket;

  constructor(scope: Construct, id: string, props: ApiConstructProps) {
    super(scope, id);
    this.table = props.table;
    this.uploadBucket = props.uploadBucket;

    const tenantAuthorizer = new authorizers.HttpUserPoolAuthorizer('TenantAuthorizer', props.tenantPool, {
      userPoolClients: [props.tenantPoolClient],
    });
    const landlordAuthorizer = new authorizers.HttpUserPoolAuthorizer('LandlordAuthorizer', props.landlordPool, {
      userPoolClients: [props.landlordPoolClient],
    });
    // A route callable by EITHER persona (e.g. GET /cases/{caseId}, which
    // resolves access via membership regardless of which pool issued the
    // token) needs an authorizer that accepts tokens from both pools'
    // issuers — HttpUserPoolAuthorizer only trusts one pool, so a small
    // Lambda authorizer that tries both pools' JWKS is used instead.
    const dualPoolAuthorizerFn = makeFunction(this, 'DualPoolAuthorizerFn', {
      entry: 'auth/dual-pool-authorizer.ts',
      environment: {
        TENANT_POOL_ID: props.tenantPool.userPoolId,
        TENANT_CLIENT_ID: props.tenantPoolClient.userPoolClientId,
        LANDLORD_POOL_ID: props.landlordPool.userPoolId,
        LANDLORD_CLIENT_ID: props.landlordPoolClient.userPoolClientId,
      },
      timeout: cdk.Duration.seconds(5),
    });
    const dualPoolAuthorizer = new authorizers.HttpLambdaAuthorizer('DualPoolAuthorizer', dualPoolAuthorizerFn, {
      responseTypes: [authorizers.HttpLambdaResponseType.SIMPLE],
      identitySource: ['$request.header.Authorization'],
      resultsCacheTtl: cdk.Duration.minutes(5),
    });

    this.httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      apiName: 'housingledger-api',
      corsPreflight: {
        allowOrigins: ['*'], // tightened post-first-deploy to the CloudFront origin
        allowMethods: [apigwv2.CorsHttpMethod.GET, apigwv2.CorsHttpMethod.POST, apigwv2.CorsHttpMethod.OPTIONS],
        allowHeaders: ['Content-Type', 'Authorization'],
      },
    });

    const commonEnv = { TABLE_NAME: props.table.tableName, UPLOAD_BUCKET: props.uploadBucket.bucketName };

    // --- Flow A/org/property/invite routes: landlord-only ---
    this.route('POST', '/orgs', 'handlers/create-org.ts', { authorizer: landlordAuthorizer, env: commonEnv, grantTable: 'write' });
    this.route('POST', '/orgs/{orgId}/properties', 'handlers/add-property.ts', { authorizer: landlordAuthorizer, env: commonEnv, grantTable: 'readwrite' });
    this.route('POST', '/orgs/{orgId}/properties/{propertyId}/invites', 'handlers/create-invite.ts', {
      authorizer: landlordAuthorizer,
      env: commonEnv,
      grantTable: 'readwrite', // requireMembership() reads the caller's membership record before the invite is written
    });

    // HL-017: the properties screen. Staff/admin checks happen in the handlers.
    this.route('GET', '/orgs/{orgId}/properties', 'handlers/list-properties.ts', { authorizer: landlordAuthorizer, env: commonEnv, grantTable: 'read' });
    this.route('POST', '/orgs/{orgId}/properties/{propertyId}/invites/{inviteId}/revoke', 'handlers/revoke-invite.ts', {
      authorizer: landlordAuthorizer,
      env: commonEnv,
      grantTable: 'readwrite', // reads the membership and the invite, then Puts the invite back revoked
    });

    // HL-002: staff log a report from any channel (phone, letter, visit...).
    this.route('POST', '/orgs/{orgId}/cases', 'handlers/staff-open-case.ts', {
      authorizer: landlordAuthorizer,
      env: commonEnv,
      grantTable: 'readwrite', // reads membership + property, then appendCaseEvent() reads before it writes
    });

    // HL-007: staff accounts and roles. Admin/role checks happen in the handlers (backend/src/auth/roles.ts).
    const landlordPoolEnv = { ...commonEnv, LANDLORD_POOL_ID: props.landlordPool.userPoolId };
    this.route('POST', '/orgs/{orgId}/staff-invites', 'handlers/create-staff-invite.ts', {
      authorizer: landlordAuthorizer,
      env: landlordPoolEnv,
      grantTable: 'readwrite', // reads the admin's membership, then writes the new one
      // Cognito sends its own invite email (no SES); AdminGetUser finds an existing landlord account.
      extraStatements: [
        new iam.PolicyStatement({ actions: ['cognito-idp:AdminCreateUser', 'cognito-idp:AdminGetUser'], resources: [props.landlordPool.userPoolArn] }),
      ],
    });
    this.route('GET', '/orgs/{orgId}/staff', 'handlers/list-staff.ts', {
      authorizer: landlordAuthorizer,
      env: landlordPoolEnv,
      grantTable: 'read',
      // Display names (emails) are looked up, never stored.
      extraStatements: [new iam.PolicyStatement({ actions: ['cognito-idp:ListUsers'], resources: [props.landlordPool.userPoolArn] })],
    });
    this.route('POST', '/orgs/{orgId}/staff/{userId}/role', 'handlers/set-staff-role.ts', {
      authorizer: landlordAuthorizer,
      env: commonEnv,
      grantTable: 'readwrite', // reads both membership rows, then Puts them back with the new role
    });
    this.route('GET', '/me/orgs', 'handlers/list-my-orgs.ts', { authorizer: landlordAuthorizer, env: commonEnv, grantTable: 'read' });
    this.route('POST', '/cases/{caseId}/owner', 'handlers/assign-case-owner.ts', {
      authorizer: landlordAuthorizer,
      env: commonEnv,
      grantTable: 'readwrite', // appendCaseEvent() reads before it writes
    });

    // --- invite redemption: tenant pool (new tenant accepting an invite) ---
    this.route('POST', '/invites/redeem', 'handlers/redeem-invite.ts', { authorizer: tenantAuthorizer, env: commonEnv, grantTable: 'readwrite' });
    // Returning tenant: recover where reports go once the browser session that held it is gone.
    this.route('GET', '/me/report-destination', 'handlers/get-report-destination.ts', { authorizer: tenantAuthorizer, env: commonEnv, grantTable: 'read' });

    // --- case routes: dual-pool (tenant OR landlord staff/admin) ---
    this.route('POST', '/cases', 'handlers/submit-report.ts', {
      authorizer: tenantAuthorizer,
      env: { ...commonEnv, SES_FROM_ADDRESS: props.sesFromAddress, SITE_URL: props.siteUrl, TENANT_POOL_ID: props.tenantPool.userPoolId },
      // HL-016 sends two emails (each capped at 4s) after the report is saved.
      timeout: cdk.Duration.seconds(20),
      // readwrite, not write-only: appendCaseEvent() reads the case
      // record and the current chain tail (GetItem/Query) before writing
      // the event. Found by live-testing against the real deployed
      // stack — AccessDeniedException on dynamodb:GetItem — because the
      // unit test suite mocks DynamoDB entirely and so never exercises
      // real IAM policy enforcement; only a genuine deployment can.
      grantTable: 'readwrite',
      extraStatements: [
        sesSendStatement(props.sesFromAddress),
        // Access tokens carry no email claim, so the tenant receipt looks the address up in the tenant pool.
        new iam.PolicyStatement({ actions: ['cognito-idp:ListUsers'], resources: [props.tenantPool.userPoolArn] }),
      ],
    });
    this.route('GET', '/cases', 'handlers/list-cases.ts', { authorizer: dualPoolAuthorizer, env: commonEnv, grantTable: 'read' });
    this.route('GET', '/cases/{caseId}', 'handlers/get-case.ts', { authorizer: dualPoolAuthorizer, env: commonEnv, grantTable: 'read' });
    this.route('GET', '/cases/{caseId}/events', 'handlers/get-case-events.ts', { authorizer: dualPoolAuthorizer, env: commonEnv, grantTable: 'read' });
    this.route('POST', '/cases/{caseId}/events', 'handlers/add-case-event.ts', {
      authorizer: dualPoolAuthorizer,
      env: commonEnv,
      grantTable: 'readwrite', // same reason as submit-report.ts above: appendCaseEvent() reads before it writes
    });
    this.route('GET', '/cases/{caseId}/verify', 'handlers/verify-case.ts', {
      authorizer: dualPoolAuthorizer,
      env: commonEnv,
      grantTable: 'read',
      grantBucket: 'read',
    });
    // HL-008: builds the ZIP (PDF, photos, ledger, anchors, offline verifier),
    // writes it under evidence-packs/ in the upload bucket and returns a
    // short-lived download link (a pack can exceed API Gateway's 6 MB limit).
    const exportPackFn = this.route('GET', '/cases/{caseId}/evidence-pack', 'handlers/export-evidence-pack.ts', {
      authorizer: dualPoolAuthorizer,
      env: { ...commonEnv, ANCHOR_BUCKET: props.anchorBucket.bucketName },
      grantTable: 'readwrite', // reads the case + full event log, then writes the audit-trail evidence_pack_exported event
      grantBucket: 'read',
      // Up to 10 photos of up to 10 MB each are held in memory with the ZIP
      // (about 200 MB at the worst case), so 1024 MB (default 256). 28 s
      // (default 10) stays under API Gateway's 30 s cap.
      timeout: cdk.Duration.seconds(28),
      memorySize: 1024,
    });
    this.uploadBucket.grantPut(exportPackFn, 'evidence-packs/*');
    // Read-only on the anchor bucket: never Put or Delete (the anchors are the outside record).
    exportPackFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [props.anchorBucket.arnForObjects('anchors/*')] }));
    exportPackFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['s3:ListBucket'],
        resources: [props.anchorBucket.bucketArn],
        conditions: { StringLike: { 's3:prefix': ['anchors/*'] } },
      }),
    );

    // --- attachments (FR-06) ---
    this.route('POST', '/cases/{caseId}/attachments/presign', 'handlers/presign-attachment.ts', {
      authorizer: dualPoolAuthorizer,
      env: commonEnv,
      grantTable: 'read',
      grantBucket: 'write',
    });
    this.route('POST', '/cases/{caseId}/attachments/confirm', 'handlers/confirm-attachment.ts', {
      authorizer: dualPoolAuthorizer,
      env: commonEnv,
      grantTable: 'readwrite', // reads the case via findCaseForCaller, then writes the attachment_added event
      grantBucket: 'read',
    });
    // --- AI (PRD section 7). Model follows the deploy region: see bedrock-model.ts ---
    const stack = cdk.Stack.of(this);
    if (cdk.Token.isUnresolved(stack.region)) throw new Error('ApiConstruct needs a concrete region to choose the Bedrock inference profile');
    const bedrock = bedrockModelFor(stack.region, stack.account);
    const aiEnv = { ...commonEnv, BEDROCK_MODEL_ID: bedrock.modelId };

    const aiFns = [
      this.route('POST', '/cases/{caseId}/attachments/{attachmentId}/ai-check', 'handlers/ai-photo-check.ts', {
        authorizer: dualPoolAuthorizer,
        env: aiEnv,
        grantTable: 'readwrite', // reads the case via findCaseForCaller, then writes ai_photo_check_completed/ai_skipped
        grantBucket: 'read',
        timeout: cdk.Duration.seconds(15), // 10s Bedrock timeout + margin
      }),
      // Staff-facing report summary (item 2). Reads up to 4 photos from S3.
      this.route('POST', '/cases/{caseId}/ai-summary', 'handlers/ai-report-summary.ts', {
        authorizer: dualPoolAuthorizer,
        env: aiEnv,
        grantTable: 'readwrite', // stores the summary item + writes ai_report_summary_completed/ai_skipped
        grantBucket: 'read',
        timeout: cdk.Duration.seconds(25), // 15s Bedrock timeout + S3 reads
        memorySize: 512, // holds up to 4 base64 photos in memory
      }),
      // Written-summary letter draft (item 3, FR-17). Staff-only, text-only.
      this.route('POST', '/cases/{caseId}/written-summary/draft', 'handlers/draft-written-summary.ts', {
        authorizer: landlordAuthorizer,
        env: aiEnv,
        grantTable: 'readwrite', // writes ai_summary_drafted/ai_skipped
        timeout: cdk.Duration.seconds(28), // 20s Bedrock timeout + margin; API Gateway's cap is 30s
      }),
    ];
    for (const fn of aiFns) {
      // Least privilege: the one inference profile, plus the foundation
      // model ONLY when reached through that profile, so IAM can't be used
      // to call the model directly in an arbitrary region (DECISIONS D4).
      fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock:InvokeModel'], resources: [bedrock.profileArn] }));
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['bedrock:InvokeModel'],
          resources: [bedrock.foundationModelArn],
          conditions: { StringEquals: { 'bedrock:InferenceProfileArn': bedrock.profileArn } },
        }),
      );
    }

    new cdk.CfnOutput(this, 'ApiUrl', { value: this.httpApi.apiEndpoint });
  }

  private route(
    method: 'GET' | 'POST',
    path: string,
    entry: string,
    opts: {
      authorizer: apigwv2.IHttpRouteAuthorizer;
      env: Record<string, string>;
      grantTable?: TableGrant;
      grantBucket?: BucketGrant;
      timeout?: cdk.Duration;
      memorySize?: number;
      extraStatements?: iam.PolicyStatement[];
    },
  ): nodejs.NodejsFunction {
    const id = `Fn${path.replace(/[^a-zA-Z0-9]/g, '')}${method}`;
    const fn = makeFunction(this, id, {
      entry,
      environment: opts.env,
      ...(opts.timeout ? { timeout: opts.timeout } : {}),
      ...(opts.memorySize ? { memorySize: opts.memorySize } : {}),
    });

    this.applyTableGrant(fn, opts.grantTable ?? 'none');
    this.applyBucketGrant(fn, opts.grantBucket ?? 'none');

    this.httpApi.addRoutes({
      path,
      methods: [method === 'GET' ? apigwv2.HttpMethod.GET : apigwv2.HttpMethod.POST],
      integration: new integrations.HttpLambdaIntegration(`${id}Integration`, fn),
      authorizer: opts.authorizer,
    });

    for (const statement of opts.extraStatements ?? []) {
      fn.addToRolePolicy(statement);
    }

    return fn;
  }

  private applyTableGrant(fn: nodejs.NodejsFunction, grant: TableGrant): void {
    if (grant === 'none') return;
    const actions = grant === 'read' ? READ_ACTIONS : grant === 'write' ? WRITE_ACTIONS : [...READ_ACTIONS, ...WRITE_ACTIONS];
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions,
        resources: [this.table.tableArn, `${this.table.tableArn}/index/*`],
      }),
    );
    // Explicit, redundant-but-intentional deny as defence in depth: even
    // if a future edit to WRITE_ACTIONS/READ_ACTIONS accidentally widened
    // to include Update/DeleteItem, this statement still blocks them on
    // this specific table, so the PRD's "no role may delete or update
    // ledger items" guarantee doesn't rest on that allowlist alone.
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        actions: ['dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:DeleteTable', 'dynamodb:UpdateTable'],
        resources: [this.table.tableArn, `${this.table.tableArn}/index/*`],
      }),
    );
  }

  private applyBucketGrant(fn: nodejs.NodejsFunction, grant: BucketGrant): void {
    if (grant === 'none') return;
    if (grant === 'read' || grant === 'readwrite') this.uploadBucket.grantRead(fn);
    if (grant === 'write' || grant === 'readwrite') this.uploadBucket.grantPut(fn);
  }
}

function sesSendStatement(fromAddress: string): iam.PolicyStatement {
  return new iam.PolicyStatement({
    actions: ['ses:SendEmail', 'ses:SendRawEmail'],
    resources: ['*'], // SES SendEmail has no resource-level ARN to scope by recipient; constrained instead by the FromAddress condition below
    conditions: { StringEquals: { 'ses:FromAddress': fromAddress } },
  });
}
