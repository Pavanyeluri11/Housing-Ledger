/**
 * GET /me/orgs — HL-007: the landlord organisations the caller belongs to,
 * with their role, so an invited staff member lands on their org's queue
 * (and the UI can hide write actions from viewers).
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, UnauthenticatedError } from '../auth/context.js';
import { READ_ROLES } from '../auth/roles.js';
import { getOrganisation, listMembershipsForUser } from '../db/org-store.js';
import { ok, serverError, unauthenticated } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const memberships = (await listMembershipsForUser(auth.userId)).filter((m) => m.status === 'active' && READ_ROLES.includes(m.role));
    const orgs = await Promise.all(
      memberships.map(async (m) => ({ orgId: m.org_id, role: m.role, name: (await getOrganisation(m.org_id))?.name ?? 'Organisation' })),
    );
    return ok({ orgs });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    return serverError(err);
  }
}
