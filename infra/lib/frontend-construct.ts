/**
 * Static frontend hosting: S3 (private, OAC-only access) + CloudFront.
 * PRD section 9's serverless cost guardrail ("no always-on server") rules
 * out any SSR hosting for the SPA.
 */
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as deployment from 'aws-cdk-lib/aws-s3-deployment';
import * as path from 'path';

export interface FrontendConstructProps {
  readonly stage: 'dev' | 'prod';
}

export class FrontendConstruct extends Construct {
  public readonly distribution: cloudfront.Distribution;
  public readonly bucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: FrontendConstructProps) {
    super(scope, id);

    this.bucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: props.stage === 'dev' ? cdk.RemovalPolicy.DESTROY : cdk.RemovalPolicy.RETAIN,
      autoDeleteObjects: props.stage === 'dev',
    });

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        // CloudFront is global, so this name must differ from the Sydney
        // stack's auto-generated one; Sydney keeps its original setting.
        origin:
          cdk.Stack.of(this).region === 'ap-southeast-2'
            ? origins.S3BucketOrigin.withOriginAccessControl(this.bucket)
            : origins.S3BucketOrigin.withOriginAccessControl(this.bucket, {
                originAccessControl: new cloudfront.S3OriginAccessControl(this, 'SiteOac', {
                  originAccessControlName: `housingledger-site-${props.stage}-${cdk.Stack.of(this).region}`,
                }),
              }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      },
      defaultRootObject: 'index.html',
      // SPA routing: any path not matching a real S3 object (client-side
      // route) falls back to index.html so React Router can handle it.
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: '/index.html' },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: '/index.html' },
      ],
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100, // UK/EU-only edge locations — matches the PRD's UK-only user base and keeps cost down
    });

    const frontendDistDir = path.join(__dirname, '..', '..', 'frontend', 'dist');
    new deployment.BucketDeployment(this, 'DeploySite', {
      sources: [deployment.Source.asset(frontendDistDir)],
      destinationBucket: this.bucket,
      distribution: this.distribution,
      distributionPaths: ['/*'],
    });

    new cdk.CfnOutput(this, 'SiteUrl', { value: `https://${this.distribution.distributionDomainName}` });
  }
}
