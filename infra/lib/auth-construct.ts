/**
 * Cognito: two separate User Pools (DECISIONS.md D3).
 *
 * TenantPool: MFA Optional — a stressed tenant reporting an emergency
 * hazard must not be blocked by an authenticator-app setup screen.
 * LandlordPool: MFA Required (TOTP only) — FR-01: "MFA required for
 * landlord roles." Cognito's MfaConfiguration is POOL-WIDE with no native
 * per-group scoping (verified against AWS docs before this design was
 * chosen), so two pools is the simplest mechanism that actually enforces
 * this difference without a custom Pre Token Generation Lambda trigger.
 */
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cognito from 'aws-cdk-lib/aws-cognito';

export class AuthConstruct extends Construct {
  public readonly tenantPool: cognito.UserPool;
  public readonly tenantPoolClient: cognito.UserPoolClient;
  public readonly landlordPool: cognito.UserPool;
  public readonly landlordPoolClient: cognito.UserPoolClient;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    const commonPasswordPolicy = {
      minLength: 12,
      requireLowercase: true,
      requireUppercase: true,
      requireDigits: true,
      requireSymbols: false,
    };

    this.tenantPool = new cognito.UserPool(this, 'TenantPool', {
      userPoolName: 'housingledger-tenants',
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: commonPasswordPolicy,
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { sms: false, otp: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    this.tenantPoolClient = this.tenantPool.addClient('TenantWebClient', {
      userPoolClientName: 'housingledger-tenant-web',
      generateSecret: false,
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      enableTokenRevocation: true,
    });

    this.landlordPool = new cognito.UserPool(this, 'LandlordPool', {
      userPoolName: 'housingledger-landlords',
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: commonPasswordPolicy,
      // FR-01: "MFA required for landlord roles."
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    this.landlordPoolClient = this.landlordPool.addClient('LandlordWebClient', {
      userPoolClientName: 'housingledger-landlord-web',
      generateSecret: false,
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      enableTokenRevocation: true,
    });
  }
}
