/**
 * GET /orgs/{orgId}/staff — HL-007: the org's landlord members (admin,
 * staff, viewer), for the staff screen and the case-owner picker. Any
 * landlord role of the org may read it (viewers need it to see who owns a
 * case). Tenants are never listed.
 *
 * Emails are looked up from the landlord Cognito pool for display only and
 * are not stored (DECISIONS.md D12).
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { READ_ROLES } from '../auth/roles.js';
import { getMembership, listStaffForOrg } from '../db/org-store.js';
import { lookupCognitoEmail } from '../services/user-lookup.js';
import { badRequest, forbidden, ok, readOnly, serverError, unauthenticated } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.pathParameters?.['orgId'];
    if (!orgId) return badRequest('orgId path parameter is required');
    const callerRole = await requireMembership(getMembership, auth, orgId, READ_ROLES);

    const poolId = process.env['LANDLORD_POOL_ID'];
    const members = (await listStaffForOrg(orgId)).filter((m) => READ_ROLES.includes(m.role));
    const staff = await Promise.all(
      members.map(async (m) => ({
        userId: m.user_id,
        role: m.role,
        status: m.status,
        createdAt: m.created_at,
        email: poolId ? await lookupCognitoEmail(poolId, m.user_id).catch(() => undefined) : undefined,
      })),
    );
    staff.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return ok({ staff, you: { userId: auth.userId, role: callerRole } });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return forbidden('not a member of this organisation');
    return serverError(err);
  }
}
