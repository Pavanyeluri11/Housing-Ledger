/**
 * POST /orgs/{orgId}/properties/{propertyId}/invites — FR-04.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { createInvite } from '../db/invite-store.js';
import { badRequest, created, serverError, unauthenticated } from '../http/responses.js';

interface CreateInviteBody {
  readonly maxUses?: number;
  readonly expiresInDays?: number;
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.pathParameters?.['orgId'];
    const propertyId = event.pathParameters?.['propertyId'];
    if (!orgId || !propertyId) return badRequest('orgId and propertyId path parameters are required');
    await requireMembership(getMembership, auth, orgId, ['admin', 'staff']);

    const body = JSON.parse(event.body ?? '{}') as CreateInviteBody;
    const maxUses = body.maxUses ?? 1;
    const expiresInDays = body.expiresInDays ?? 90;
    if (maxUses < 1) return badRequest('maxUses must be at least 1');
    if (expiresInDays < 1) return badRequest('expiresInDays must be at least 1');

    const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000).toISOString();
    const { invite, code } = await createInvite({ orgId, propertyId, maxUses, expiresAt });

    // The plaintext code is returned ONLY in this response, to the admin
    // who requested it, for them to share by letter/email — it is never
    // stored anywhere (db/invite-store.ts stores only its sha256 hash).
    return created({ inviteId: invite.invite_id, code, expiresAt: invite.expires_at, maxUses: invite.max_uses });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ForbiddenError) return badRequest(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
