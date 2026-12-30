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
import * as iam from 'aws-cdk-lib/aws-iam';
import { makeFunction } from './lambda-factory';

export interface AuthConstructProps {
  readonly stage: 'dev' | 'prod';
  /** The live site, e.g. https://dxxxx.cloudfront.net. OAuth sends users back to `${siteUrl}/auth/callback`. */
  readonly siteUrl: string;
  /**
   * Name of a Secrets Manager secret holding `{ clientId, clientSecret }` for a
   * Google OAuth client (D22). When unset, no Google sign-in is configured and
   * the app keeps email + password only. The secret's values never appear in
   * the template: CloudFormation resolves them at deploy time.
   */
  readonly googleOAuthSecretName?: string;
}

/**
 * Sign-in pages (OAuth) for one pool: Cognito's own domain
 * `https://<prefix>.auth.<region>.amazoncognito.com`, the endpoints
 * `/oauth2/authorize`, `/oauth2/token` and, for Google, `/oauth2/idpresponse`.
 */
export interface PoolOAuth {
  readonly domain: cognito.UserPoolDomain;
  readonly host: string;
}

export class AuthConstruct extends Construct {
  public readonly tenantPool: cognito.UserPool;
  public readonly tenantPoolClient: cognito.UserPoolClient;
  public readonly landlordPool: cognito.UserPool;
  public readonly landlordPoolClient: cognito.UserPoolClient;
  public readonly tenantOAuth: PoolOAuth;
  public readonly landlordOAuth: PoolOAuth;

  constructor(scope: Construct, id: string, props: AuthConstructProps) {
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

    // D22: Google sign-in for both pools. Cognito is the OAuth server our
    // app talks to (Authorization Code + PKCE, public client); Cognito in
    // turn is a confidential client of Google. Our API only ever sees
    // Cognito tokens, exactly as with email + password.
    const google = props.googleOAuthSecretName
      ? {
          clientId: cdk.SecretValue.secretsManager(props.googleOAuthSecretName, { jsonField: 'clientId' }).unsafeUnwrap(),
          clientSecretValue: cdk.SecretValue.secretsManager(props.googleOAuthSecretName, { jsonField: 'clientSecret' }),
        }
      : undefined;

    const callbackUrls = [`${props.siteUrl}/auth/callback`];
    const logoutUrls = [`${props.siteUrl}/`];
    if (props.stage === 'dev') {
      callbackUrls.push('http://localhost:5173/auth/callback');
      logoutUrls.push('http://localhost:5173/');
    }

    const setUp = (
      name: 'tenant' | 'landlord',
      pool: cognito.UserPool,
      clientName: string,
      domainPrefix: string,
    ): { client: cognito.UserPoolClient; oauth: PoolOAuth } => {
      // Pre sign-up hook (one per pool, same code): links a first Google
      // sign-in to an existing account with the same verified email, so a
      // person keeps one account and one user id, which every membership and
      // case uses.
      const label = name === 'tenant' ? 'Tenant' : 'Landlord';
      const linkFn = makeFunction(this, `${label}PreSignUpFn`, {
        entry: 'handlers/pre-signup-link.ts',
        timeout: cdk.Duration.seconds(5), // Cognito waits at most 5 s for a trigger
      });
      pool.addTrigger(cognito.UserPoolOperation.PRE_SIGN_UP, linkFn);
      // A separate policy, not the function's default one: the pool depends on
      // the function (its trigger), so the function must not depend on the pool.
      new iam.Policy(this, `${label}PreSignUpPolicy`, {
        roles: [linkFn.role!],
        statements: [
          new iam.PolicyStatement({
            actions: ['cognito-idp:ListUsers', 'cognito-idp:AdminLinkProviderForUser'],
            resources: [pool.userPoolArn],
          }),
        ],
      });

      const providers = [cognito.UserPoolClientIdentityProvider.COGNITO];
      let idp: cognito.UserPoolIdentityProviderGoogle | undefined;
      if (google) {
        idp = new cognito.UserPoolIdentityProviderGoogle(this, `${label}Google`, {
          userPool: pool,
          clientId: google.clientId,
          clientSecretValue: google.clientSecretValue,
          scopes: ['openid', 'email'], // no name, photo or anything else (D12: keep personal data to a minimum)
          attributeMapping: {
            email: cognito.ProviderAttribute.GOOGLE_EMAIL,
            emailVerified: cognito.ProviderAttribute.GOOGLE_EMAIL_VERIFIED,
          },
        });
        providers.push(cognito.UserPoolClientIdentityProvider.GOOGLE);
      }

      const client = pool.addClient(name === 'tenant' ? 'TenantWebClient' : 'LandlordWebClient', {
        userPoolClientName: clientName,
        generateSecret: false,
        authFlows: { userSrp: true },
        preventUserExistenceErrors: true,
        accessTokenValidity: cdk.Duration.hours(1),
        idTokenValidity: cdk.Duration.hours(1),
        refreshTokenValidity: cdk.Duration.days(30),
        enableTokenRevocation: true,
        supportedIdentityProviders: providers,
        oAuth: {
          // Authorization Code only (with PKCE, enforced by the app); no implicit flow.
          flows: { authorizationCodeGrant: true, implicitCodeGrant: false },
          scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL],
          callbackUrls,
          logoutUrls,
        },
      });
      if (idp) client.node.addDependency(idp);

      const domain = pool.addDomain(name === 'tenant' ? 'TenantDomain' : 'LandlordDomain', {
        cognitoDomain: { domainPrefix },
      });
      const host = `${domainPrefix}.auth.${cdk.Stack.of(this).region}.amazoncognito.com`;
      return { client, oauth: { domain, host } };
    };

    // Sign-in domain names. London (the real home) gets "-uk"; the Sydney
    // rehearsal stack keeps its original names while it winds down.
    const suffix = cdk.Stack.of(this).region === 'ap-southeast-2' ? '' : '-uk';
    const tenant = setUp('tenant', this.tenantPool, 'housingledger-tenant-web', `housingledger-tenant-${props.stage}${suffix}`);
    this.tenantPoolClient = tenant.client;
    this.tenantOAuth = tenant.oauth;
    const landlord = setUp('landlord', this.landlordPool, 'housingledger-landlord-web', `housingledger-staff-${props.stage}${suffix}`);
    this.landlordPoolClient = landlord.client;
    this.landlordOAuth = landlord.oauth;
  }
}
