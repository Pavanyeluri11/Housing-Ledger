/**
 * POST /invites/redeem — Flow B steps 1-3: tenant enters an invite code,
 * creates/links their account to the property, org and tenant membership.
 * AC-14: expired/exhausted/revoked codes rejected with a clear message.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { requireAuthContext, UnauthenticatedError } from '../auth/context.js';
import {
  redeemInvite,
  InviteNotFoundError,
  InviteExpiredError,
  InviteRevokedError,
  InviteExhaustedError,
} from '../db/invite-store.js';
import { addMembership, ensureUserRecord } from '../db/org-store.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { casePkByOrg, caseSk, propertySk, propertyPk, tenantCasePointerPk, tenantCasePointerSk } from '../db/keys.js';
import type { CaseRecord, PropertyRecord } from '../db/records.js';
import { appendCaseEvent } from '../db/case-store.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { badRequest, ok, serverError, unauthenticated } from '../http/responses.js';

interface RedeemBody {
  readonly code: string;
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const body = JSON.parse(event.body ?? '{}') as RedeemBody;
    if (!body.code?.trim()) return badRequest('code is required');

    const invite = await redeemInvite(body.code.trim().toUpperCase());

    await ensureUserRecord(auth.userId, auth.email, 'tenant');
    await addMembership({ userId: auth.userId, orgId: invite.org_id, role: 'tenant', propertyId: invite.property_id });

    // HL-002: an invite made with "Link a tenant" also gives this tenant the
    // staff-logged case: the same pointer item a tenant's own report gets,
    // plus a `tenant_linked` event so the link is in the record.
    let linkedCaseId: string | undefined;
    if (invite.case_id) {
      const caseResult = await ddb.send(
        new GetCommand({ TableName: TABLE_NAME, Key: { PK: casePkByOrg(invite.org_id), SK: caseSk(invite.case_id) } }),
      );
      const linkedCase = caseResult.Item as CaseRecord | undefined;
      if (linkedCase && linkedCase.property_id === invite.property_id) {
        await ddb.send(
          new PutCommand({
            TableName: TABLE_NAME,
            Item: {
              PK: tenantCasePointerPk(auth.userId),
              SK: tenantCasePointerSk(linkedCase.case_id),
              entity_type: 'CASE_POINTER',
              case_id: linkedCase.case_id,
              case_pk: linkedCase.PK,
              case_sk: linkedCase.SK,
            },
          }),
        );
        await appendCaseEvent({
          caseId: linkedCase.case_id,
          orgId: invite.org_id,
          ownerUserId: undefined,
          eventType: 'tenant_linked',
          actorId: auth.userId,
          actorRole: 'tenant',
          at: new Date().toISOString(),
          payload: { invite_id: invite.invite_id },
          holidays: await loadHolidaySet(),
        });
        linkedCaseId = linkedCase.case_id;
      }
    }

    const propertyResult = await ddb.send(
      new GetCommand({ TableName: TABLE_NAME, Key: { PK: propertyPk(invite.org_id), SK: propertySk(invite.property_id) } }),
    );
    const property = propertyResult.Item as PropertyRecord | undefined;

    // Flow B step 3: "The system shows the property address for the
    // tenant to confirm" — the response hands back exactly what the UI
    // needs to render that confirmation screen.
    return ok({
      orgId: invite.org_id,
      propertyId: invite.property_id,
      addressLines: property?.address_lines ?? [],
      postcode: property?.postcode ?? '',
      ...(linkedCaseId ? { linkedCaseId } : {}),
    });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof InviteNotFoundError) return badRequest('This invite code was not recognised.');
    if (err instanceof InviteExpiredError) return badRequest('This invite code has expired.');
    if (err instanceof InviteRevokedError) return badRequest('This invite code has been revoked.');
    if (err instanceof InviteExhaustedError) return badRequest('This invite code has already been used its maximum number of times.');
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
