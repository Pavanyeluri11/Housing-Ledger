/**
 * GET /orgs/{orgId}/properties (HL-017): the org's properties, each with its
 * tenant invites (uses left, expiry, revoked). Landlord admin or staff only.
 *
 * The invite CODE is never returned: only its hash is stored, and the
 * plaintext is shown once, in the POST .../invites response.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { listPropertiesForOrg } from '../db/property-store.js';
import { listInvitesForProperty } from '../db/invite-store.js';
import type { InviteRecord } from '../db/records.js';
import { badRequest, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';

export type InviteStatus = 'active' | 'revoked' | 'expired' | 'used_up';

export interface InviteView {
  readonly inviteId: string;
  readonly maxUses: number;
  readonly uses: number;
  readonly usesLeft: number;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly status: InviteStatus;
}

export function inviteView(invite: InviteRecord, now: Date): InviteView {
  const usesLeft = Math.max(0, invite.max_uses - invite.uses);
  const status: InviteStatus = invite.revoked
    ? 'revoked'
    : new Date(invite.expires_at).getTime() <= now.getTime()
      ? 'expired'
      : usesLeft === 0
        ? 'used_up'
        : 'active';
  return {
    inviteId: invite.invite_id,
    maxUses: invite.max_uses,
    uses: invite.uses,
    usesLeft,
    expiresAt: invite.expires_at,
    createdAt: invite.created_at,
    status,
  };
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.pathParameters?.['orgId'];
    if (!orgId) return badRequest('orgId path parameter is required');
    await requireMembership(getMembership, auth, orgId, ['admin', 'staff']);

    const now = new Date();
    const properties = await listPropertiesForOrg(orgId);
    const withInvites = await Promise.all(
      properties.map(async (p) => {
        const invites = await listInvitesForProperty(orgId, p.property_id);
        return {
          propertyId: p.property_id,
          addressLines: p.address_lines,
          postcode: p.postcode,
          ...(p.unit_ref ? { unitRef: p.unit_ref } : {}),
          createdAt: p.created_at,
          invites: invites
            .map((i) => inviteView(i, now))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        };
      }),
    );
    withInvites.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return ok({ properties: withInvites });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return badRequest(err.message);
    return serverError(err);
  }
}
