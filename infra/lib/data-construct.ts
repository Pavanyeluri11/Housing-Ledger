/**
 * Data layer: the single-table DynamoDB design (backend/src/db/keys.ts)
 * and the S3 upload bucket for attachments (FR-06) with Object Lock (PRD
 * section 8/9/14, DECISIONS.md D7).
 */
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as s3 from 'aws-cdk-lib/aws-s3';

export interface DataConstructProps {
  /** 'dev' uses GOVERNANCE Object Lock mode; any other stage uses COMPLIANCE — see DECISIONS.md D7 for why COMPLIANCE is gated this way (irreversible once real data exists). */
  readonly stage: 'dev' | 'prod';
}

/**
 * Bucket names are global, so they carry the account and, outside the
 * original Sydney rehearsal stack, the region (London: ...-eu-west-2).
 * Sydney keeps its old names so that stack is not replaced while it winds down.
 */
function bucketNameFor(kind: 'uploads' | 'anchors', stage: string, stack: cdk.Stack): string {
  const base = `housingledger-${kind}-${stage}-${stack.account}`;
  return stack.region === 'ap-southeast-2' ? base : `${base}-${stack.region}`;
}

export class DataConstruct extends Construct {
  public readonly table: dynamodb.Table;
  public readonly uploadBucket: s3.Bucket;
  public readonly anchorBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: DataConstructProps) {
    super(scope, id);

    // On-demand billing (DECISIONS.md D5): zero cost when idle, which is
    // the whole point at pilot scale (PRD section 9's cost guardrails).
    this.table = new dynamodb.Table(this, 'Table', {
      tableName: 'housingledger',
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true }, // PRD section 11 "Backup"
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      removalPolicy: props.stage === 'dev' ? cdk.RemovalPolicy.DESTROY : cdk.RemovalPolicy.RETAIN,
    });

    // GSI1: access pattern 1 (open cases by org, sorted by nearest due
    // date). GSI2: access pattern 5 (invite lookup by code hash).
    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });
    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI2',
      partitionKey: { name: 'GSI2PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI2SK', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // PRD section 8 "Ledger integrity": "evidence files stored in S3
    // Object Lock". DECISIONS.md D7: COMPLIANCE mode cannot be shortened
    // or removed by ANYONE including root once applied — deploying it
    // with an undecided retention period (PRD section 14's open question)
    // would be irreversible, so dev uses GOVERNANCE (tamper-resistant
    // against ordinary users, but an admin CAN override with
    // s3:BypassGovernanceRetention if needed to clean up test data) and
    // only prod would ever move to COMPLIANCE, deliberately NOT wired up
    // here until that retention decision is actually made.
    this.uploadBucket = new s3.Bucket(this, 'UploadBucket', {
      bucketName: bucketNameFor('uploads', props.stage, cdk.Stack.of(this)),
      versioned: true, // required for Object Lock
      objectLockEnabled: true,
      objectLockDefaultRetention:
        props.stage === 'dev'
          ? s3.ObjectLockRetention.governance(cdk.Duration.days(30))
          : undefined, // prod: deliberately unset pending PRD section 14's retention decision
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET],
          allowedOrigins: ['*'], // tightened to the deployed frontend's exact origin post-first-deploy
          allowedHeaders: ['*'],
          maxAge: 3000,
        },
      ],
      lifecycleRules: [
        // PRD section 9: "S3 lifecycle rules for temporary uploads" — abort
        // incomplete multipart uploads promptly so they don't accrue
        // storage cost silently.
        { abortIncompleteMultipartUploadAfter: cdk.Duration.days(1) },
        // HL-008: evidence-pack ZIPs are copies, rebuilt on every export from
        // the ledger and the original files, so they expire after 7 days
        // (Object Lock still keeps each version for its retention period).
        {
          id: 'ExpireEvidencePackCopies',
          prefix: 'evidence-packs/',
          expiration: cdk.Duration.days(7),
          noncurrentVersionExpiration: cdk.Duration.days(1),
        },
      ],
      removalPolicy: props.stage === 'dev' ? cdk.RemovalPolicy.DESTROY : cdk.RemovalPolicy.RETAIN,
      // NOTE: autoDeleteObjects relies on a Lambda-backed custom resource
      // issuing plain DeleteObject calls. With objectLockDefaultRetention
      // set (dev, GOVERNANCE, 30 days), that custom resource lacks
      // s3:BypassGovernanceRetention, so objects uploaded during a dev
      // stack's lifetime will NOT actually be removed by `cdk destroy` —
      // the bucket deletion itself will fail with "BucketNotEmpty" until
      // those objects' retention windows lapse or someone manually
      // bypasses the lock. Flagged explicitly rather than silently
      // assumed to work: dev-stack teardown with real uploaded test files
      // needs a manual `aws s3api delete-object --bypass-governance-retention`
      // pass first, or simply waiting out the 30-day window.
      autoDeleteObjects: props.stage === 'dev',
    });

    // HL-009 "Daily hash anchoring outside the main data store": a separate
    // bucket (not the upload bucket) so an anchor can never be confused
    // with, or overwritten alongside, case evidence files. Object Lock,
    // same GOVERNANCE-in-dev / COMPLIANCE-gated-for-prod split as the
    // upload bucket above (D7) and for the same reason: COMPLIANCE cannot
    // be shortened or removed by anyone, including root, so it is not
    // switched on until a retention period is actually confirmed.
    //
    // Retention: the roadmap and PRD leave the real retention period an
    // open owner decision (same gap as D7's). 1 year is a placeholder
    // ONLY, chosen to keep dev's GOVERNANCE lock from running indefinitely
    // during testing — DECISIONS.md D17 records that the owner must set
    // the real period (tenant disputes / Ombudsman cases can run for
    // years) before any anchor is relied on for real data.
    this.anchorBucket = new s3.Bucket(this, 'AnchorBucket', {
      bucketName: bucketNameFor('anchors', props.stage, cdk.Stack.of(this)),
      versioned: true, // required for Object Lock
      objectLockEnabled: true,
      objectLockDefaultRetention:
        props.stage === 'dev' ? s3.ObjectLockRetention.governance(cdk.Duration.days(365)) : undefined,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: props.stage === 'dev' ? cdk.RemovalPolicy.DESTROY : cdk.RemovalPolicy.RETAIN,
      // Same caveat as the upload bucket: with GOVERNANCE retention set,
      // `cdk destroy` in dev will leave this bucket non-empty until the
      // retention window lapses or someone bypasses it manually.
      autoDeleteObjects: props.stage === 'dev',
    });
  }
}
