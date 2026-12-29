/**
 * Authenticated-request context, derived ONLY from the verified identity on
 * the API Gateway event — never from the request body or path.
 *
 * PRD section 10 (Security): "Every API handler derives org_id and role from
 * the Cognito token... never from the request body." This module is the
 * single place that extraction happens, so every handler goes through the
 * same code path and AC-08's cross-org isolation test exercises it directly.
 *
 * Two authorizer shapes are supported, because this API uses two different
 * authorizer types (infra/lib/api-construct.ts):
 *   - Native HttpUserPoolAuthorizer (single-pool routes): claims live at
 *     `event.requestContext.authorizer.jwt.claims`.
 *   - The custom dual-pool Lambda authorizer (routes callable by either
 *     persona, auth/dual-pool-authorizer.ts): claims are forwarded via the
 *     simple-response `context` field, which API Gateway surfaces at
 *     `event.requestContext.authorizer.lambda`.
 * Both shapes are checked here so every handler works unmodified regardless
 * of which authorizer fronts its route.
 */

import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyEventV2WithLambdaAuthorizer } from 'aws-lambda';
import type { MembershipRole } from '../db/records.js';

export class UnauthenticatedError extends Error {}
export class ForbiddenError extends Error {}
/** HL-007: the caller IS an active member of the org, but their role may not do this. */
export class RoleNotAllowedError extends ForbiddenError {}
/** HL-007: the caller's role is `viewer` (read-only) and the action writes. Handlers answer 403. */
export class ReadOnlyRoleError extends RoleNotAllowedError {}

export interface AuthContext {
  readonly userId: string; // Cognito sub
  /**
   * Present only when the caller sent an ID token (or a Lambda-authorizer
   * context that forwarded it). ABSENT for a standard Cognito ACCESS
   * token — access tokens never carry an email claim; only sub, scope,
   * token_use, etc. do. Confirmed against a real deployed pool and a
   * real frontend-issued token, not assumed: treating email as always
   * present caused every authenticated request to fail with
   * "missing email claim" once tested against a live Cognito session,
   * because the frontend (lib/auth.ts's getAccessToken) correctly sends
   * the access token, not the ID token. No authorization decision in
   * this codebase depends on email — every real check uses `userId`
   * (sub) via membership records — so it is optional here, and the one
   * place that wants it for a nicer user record (handlers/redeem-invite.ts)
   * falls back gracefully when it's absent.
   */
  readonly email?: string;
  readonly groups: readonly string[];
}

type SupportedEvent =
  | APIGatewayProxyEventV2WithJWTAuthorizer
  | APIGatewayProxyEventV2WithLambdaAuthorizer<Record<string, string>>;

function extractClaims(event: SupportedEvent): Record<string, unknown> | undefined {
  const authorizer = event.requestContext.authorizer as
    | { jwt?: { claims?: Record<string, unknown> }; lambda?: Record<string, unknown> }
    | undefined;
  if (authorizer?.jwt?.claims) return authorizer.jwt.claims;
  if (authorizer?.lambda) return authorizer.lambda;
  return undefined;
}

/**
 * Extracts the verified identity from an API Gateway HTTP API event, secured
 * by either a native Cognito JWT authorizer or the dual-pool Lambda
 * authorizer. Throws rather than returning undefined, so a handler that
 * forgets to call this at all simply cannot proceed — there is no code path
 * where a handler silently runs unauthenticated.
 */
export function requireAuthContext(event: SupportedEvent): AuthContext {
  const claims = extractClaims(event);
  if (!claims) throw new UnauthenticatedError('no verified identity on request context');
  const sub = claims['sub'];
  if (typeof sub !== 'string' || !sub) throw new UnauthenticatedError('missing sub claim');
  const emailClaim = claims['email'];
  const email = typeof emailClaim === 'string' && emailClaim ? emailClaim : undefined;
  const groupsClaim = claims['cognito:groups'];
  const groups = typeof groupsClaim === 'string' ? groupsClaim.split(',').filter(Boolean) : [];
  return { userId: sub, ...(email ? { email } : {}), groups };
}

/**
 * Asserts the authenticated user holds an ACTIVE membership of `orgId` with
 * one of `allowedRoles`, and returns that membership. This — not the
 * request body, not a path parameter — is the sole source of `org_id` for
 * every subsequent query a handler makes. A handler that wants to act "as
 * org X" but has no active membership of org X gets a ForbiddenError before
 * touching any case/property data, which is exactly AC-08's requirement
 * ("Staff user of organisation A requests a case of organisation B -> 404").
 *
 * Handlers return 404 rather than surfacing this 403 directly for
 * case/property lookups specifically (see handlers/get-case.ts) so a
 * cross-org probe cannot even learn "this case exists but isn't yours" —
 * but the distinction is applied at the handler layer, not here, so this
 * function's contract stays simple: Forbidden means "not a member", full stop.
 */
export async function requireMembership(
  getMembership: (userId: string, orgId: string) => Promise<{ role: MembershipRole; status: string } | undefined>,
  auth: AuthContext,
  orgId: string,
  allowedRoles: readonly MembershipRole[],
): Promise<MembershipRole> {
  const membership = await getMembership(auth.userId, orgId);
  if (!membership || membership.status !== 'active') {
    throw new ForbiddenError(`user ${auth.userId} has no active membership of org ${orgId}`);
  }
  if (!allowedRoles.includes(membership.role)) {
    if (membership.role === 'viewer') {
      throw new ReadOnlyRoleError(`role viewer is read-only; requires one of ${allowedRoles.join(', ')}`);
    }
    throw new RoleNotAllowedError(`role ${membership.role} is not permitted; requires one of ${allowedRoles.join(', ')}`);
  }
  return membership.role;
}
