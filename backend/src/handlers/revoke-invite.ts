/**
 * POST /orgs/{orgId}/properties/{propertyId}/invites/{inviteId}/revoke
 * (HL-017). Landlord admin or staff only. Uses revokeInvite(), which reads
 * the invite and writes it back with `revoked: true` (UpdateItem is denied).
 * Revoking an already-revoked invite is a no-op success.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { revokeInvite, InviteNotFoundError } from '../db/invite-store.js';
import { badRequest, notFound, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.pathParameters?.['orgId'];
    const propertyId = event.pathParameters?.['propertyId'];
    const inviteId = event.pathParameters?.['inviteId'];
    if (!orgId || !propertyId || !inviteId) return badRequest('orgId, propertyId and inviteId path parameters are required');
    await requireMembership(getMembership, auth, orgId, ['admin', 'staff']);

    await revokeInvite(orgId, propertyId, inviteId);
    return ok({ inviteId, revoked: true });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return badRequest(err.message);
    if (err instanceof InviteNotFoundError) return notFound('invite not found');
    return serverError(err);
  }
}
