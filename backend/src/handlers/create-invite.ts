/**
 * POST /orgs/{orgId}/properties/{propertyId}/invites — FR-04.
 *
 * HL-002 "Link a tenant": with `caseId`, the invite is tied to a
 * staff-logged case on this property. The tenant who redeems it can then
 * see that case and its full timeline. The case gets an `invite_created`
 * event (the invite id only, never the code).
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { actorRoleFor } from '../auth/roles.js';
import { createInvite } from '../db/invite-store.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { casePkByOrg, caseSk } from '../db/keys.js';
import type { CaseRecord } from '../db/records.js';
import { appendCaseEvent } from '../db/case-store.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { badRequest, created, notFound, serverError, unauthenticated, readOnly } from '../http/responses.js';

interface CreateInviteBody {
  readonly maxUses?: number;
  readonly expiresInDays?: number;
  readonly caseId?: string;
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.pathParameters?.['orgId'];
    const propertyId = event.pathParameters?.['propertyId'];
    if (!orgId || !propertyId) return badRequest('orgId and propertyId path parameters are required');
    const role = await requireMembership(getMembership, auth, orgId, ['admin', 'staff']);

    const body = JSON.parse(event.body ?? '{}') as CreateInviteBody;
    const maxUses = body.maxUses ?? 1;
    const expiresInDays = body.expiresInDays ?? 90;
    if (maxUses < 1) return badRequest('maxUses must be at least 1');
    if (expiresInDays < 1) return badRequest('expiresInDays must be at least 1');

    let linkCase: CaseRecord | undefined;
    if (body.caseId !== undefined) {
      if (typeof body.caseId !== 'string' || !body.caseId) return badRequest('caseId must be a case id');
      const found = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: casePkByOrg(orgId), SK: caseSk(body.caseId) } }));
      linkCase = found.Item as CaseRecord | undefined;
      if (!linkCase || linkCase.org_id !== orgId) return notFound('case not found');
      if (linkCase.property_id !== propertyId) return badRequest('the case is for a different property');
      if (linkCase.mode !== 'staff_logged') return badRequest('only staff-logged cases need a tenant linked');
    }

    const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000).toISOString();
    const { invite, code } = await createInvite({ orgId, propertyId, maxUses, expiresAt, ...(linkCase ? { caseId: linkCase.case_id } : {}) });

    if (linkCase) {
      await appendCaseEvent({
        caseId: linkCase.case_id,
        orgId,
        ownerUserId: undefined,
        eventType: 'invite_created',
        actorId: auth.userId,
        actorRole: actorRoleFor(role),
        at: new Date().toISOString(),
        payload: { invite_id: invite.invite_id, purpose: 'link_tenant', expires_at: invite.expires_at },
        holidays: await loadHolidaySet(),
      });
    }

    // The plaintext code is returned ONLY in this response, to the admin
    // who requested it, for them to share by letter/email — it is never
    // stored anywhere (db/invite-store.ts stores only its sha256 hash).
    return created({ inviteId: invite.invite_id, code, expiresAt: invite.expires_at, maxUses: invite.max_uses });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return badRequest(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
