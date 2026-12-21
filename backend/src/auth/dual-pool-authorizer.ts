/**
 * Lambda authorizer accepting a valid JWT access token from EITHER the
 * tenant pool OR the landlord pool. API Gateway's native HttpUserPoolAuthorizer
 * only trusts ONE pool, so routes callable by both personas (e.g.
 * GET /cases/{caseId}, whose actual access check happens inside the
 * handler via membership lookup) need this instead.
 *
 * Verifies signature + issuer + audience + expiry using aws-jwt-verify —
 * one verifier per pool, tried in order — then returns the verified
 * claims via the `context` field of the simple IAM response. API Gateway
 * HTTP API surfaces that context to the downstream Lambda integration at
 * `event.requestContext.authorizer.lambda`, NOT at `.jwt.claims` (that
 * second shape only exists for the native JWT authorizer type). See
 * backend/src/auth/context.ts's `requireAuthContext`, which reads BOTH
 * shapes so every handler works unmodified regardless of which authorizer
 * fronted the route.
 */
import type { APIGatewayRequestAuthorizerEventV2, APIGatewaySimpleAuthorizerWithContextResult } from 'aws-lambda';
import { CognitoJwtVerifier } from 'aws-jwt-verify';

const tenantVerifier = CognitoJwtVerifier.create({
  userPoolId: process.env['TENANT_POOL_ID']!,
  tokenUse: 'access',
  clientId: process.env['TENANT_CLIENT_ID']!,
});
const landlordVerifier = CognitoJwtVerifier.create({
  userPoolId: process.env['LANDLORD_POOL_ID']!,
  tokenUse: 'access',
  clientId: process.env['LANDLORD_CLIENT_ID']!,
});

export async function handler(
  event: APIGatewayRequestAuthorizerEventV2,
): Promise<APIGatewaySimpleAuthorizerWithContextResult<Record<string, string>>> {
  const header = event.headers?.['authorization'] ?? event.headers?.['Authorization'];
  const token = header?.startsWith('Bearer ') ? header.slice(7) : header;
  if (!token) return { isAuthorized: false, context: {} };

  for (const verifier of [tenantVerifier, landlordVerifier]) {
    try {
      const payload = await verifier.verify(token);
      return {
        isAuthorized: true,
        context: {
          sub: payload.sub,
          email: typeof payload['email'] === 'string' ? payload['email'] : '',
          'cognito:groups': Array.isArray(payload['cognito:groups']) ? payload['cognito:groups'].join(',') : '',
          token_use: payload.token_use,
        },
      };
    } catch {
      continue;
    }
  }
  return { isAuthorized: false, context: {} };
}
