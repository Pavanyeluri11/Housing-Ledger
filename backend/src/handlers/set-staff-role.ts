/**
 * POST /orgs/{orgId}/staff/{userId}/role { role } — HL-007: an admin sets a
 * member's role (admin, staff or viewer). The last active admin cannot be
 * demoted, so an org can never lock itself out.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { ADMIN_ROLES, isStaffRole, STAFF_ROLES } from '../auth/roles.js';
import { getMembership, listStaffForOrg, MembershipNotFoundError, setMembershipRole } from '../db/org-store.js';
import { badRequest, conflict, forbidden, notFound, ok, readOnly, serverError, unauthenticated } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.pathParameters?.['orgId'];
    const userId = event.pathParameters?.['userId'];
    if (!orgId || !userId) return badRequest('orgId and userId path parameters are required');
    await requireMembership(getMembership, auth, orgId, ADMIN_ROLES);

    const body = JSON.parse(event.body ?? '{}') as { role?: unknown };
    if (typeof body !== 'object' || body === null || !isStaffRole(body.role)) return badRequest(`role must be one of ${STAFF_ROLES.join(', ')}`);
    const role = body.role;

    const target = await getMembership(userId, orgId);
    if (!target || target.status !== 'active' || target.role === 'tenant') return notFound('staff member not found');
    if (target.role === role) return ok({ userId, role });

    if (target.role === 'admin') {
      const admins = (await listStaffForOrg(orgId)).filter((m) => m.status === 'active' && m.role === 'admin');
      if (admins.length <= 1) return conflict('the organisation needs at least one admin');
    }

    await setMembershipRole(orgId, userId, role);
    console.log(JSON.stringify({ event: 'staff_role_changed', org_id: orgId, user_id: userId, from: target.role, to: role, changed_by: auth.userId }));
    return ok({ userId, role });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return forbidden('only an admin of this organisation can change roles');
    if (err instanceof MembershipNotFoundError) return notFound('staff member not found');
    if (err instanceof ConditionalCheckFailedException) return conflict('the role was changed by someone else; reload and try again');
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
