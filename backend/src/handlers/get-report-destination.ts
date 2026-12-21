/**
 * GET /me/report-destination — where a signed-in tenant's next report
 * should go, for a returning tenant whose browser no longer holds the
 * onboarding context (frontend lib/tenant-context.ts keeps it in
 * sessionStorage, which is gone once the tab closes).
 *
 * Resolution order:
 *   1. An active tenant membership (linked mode, from invite redemption).
 *   2. The landlord repairs email on the tenant's most recent unlinked
 *      case (unlinked mode, Flow F) — an address the tenant entered
 *      themselves, so returning it to them discloses nothing new.
 *   3. Nothing known: the client asks the tenant.
 *
 * This is a convenience lookup only. POST /cases still re-validates an
 * orgId against the caller's membership server-side, so a client that
 * ignores or alters this answer gains nothing.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { requireAuthContext, UnauthenticatedError } from '../auth/context.js';
import { listMembershipsForUser } from '../db/org-store.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { casePkByOwner } from '../db/keys.js';
import type { CaseRecord } from '../db/records.js';
import { ok, serverError, unauthenticated } from '../http/responses.js';

export type ReportDestination =
  | { mode: 'linked'; orgId: string }
  | { mode: 'unlinked'; unlinkedRepairsEmail: string }
  | { mode: 'none' };

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);

    const memberships = await listMembershipsForUser(auth.userId);
    const tenantMembership = memberships
      .filter((m) => m.role === 'tenant' && m.status === 'active')
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (tenantMembership) {
      return ok({ mode: 'linked', orgId: tenantMembership.org_id } satisfies ReportDestination);
    }

    const owned = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': casePkByOwner(auth.userId), ':prefix': 'CASE#' },
      }),
    );
    const latestUnlinked = ((owned.Items as CaseRecord[] | undefined) ?? [])
      .filter((c) => c.mode === 'unlinked' && c.unlinked_repairs_email)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (latestUnlinked?.unlinked_repairs_email) {
      return ok({ mode: 'unlinked', unlinkedRepairsEmail: latestUnlinked.unlinked_repairs_email } satisfies ReportDestination);
    }

    return ok({ mode: 'none' } satisfies ReportDestination);
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    return serverError(err);
  }
}
