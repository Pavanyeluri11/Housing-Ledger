/**
 * GET /cases — access patterns 1 & 2 combined: an org's open cases sorted
 * by nearest due date (FR-12 dashboard), or a tenant's own cases, chosen by
 * which identity the caller presents.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { QueryCommand, BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { READ_ROLES } from '../auth/roles.js';
import { ownerView } from './get-case.js';
import { loadFallbackHolidaySet } from '../clock/bank-holidays.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { caseGsi1PkOpenByOrg, casePkByOwner, tenantCasePointerPk } from '../db/keys.js';
import { EMERGENCY_HAZARDS, hazardCategoryOf, isReportChannel } from '../domain/types.js';
import type { CaseRecord } from '../db/records.js';
import { badRequest, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.queryStringParameters?.['orgId'];

    if (orgId) {
      // FR-12: staff/admin dashboard view, sorted by nearest due date —
      // GSI1's sort key IS the due date, so ScanIndexForward:true gives the
      // ordering for free with no application-side sort.
      await requireMembership(getMembership, auth, orgId, READ_ROLES);
      const statusFilter = event.queryStringParameters?.['status'];
      // HL-002: filter the queue by how the report arrived. `app` = tenant
      // app reports, which have no channel recorded.
      const channelFilter = event.queryStringParameters?.['channel'];
      if (channelFilter && channelFilter !== 'app' && !isReportChannel(channelFilter)) {
        return badRequest('channel must be "app" or one of the recognised channels');
      }
      // HL-007: "My cases" (owner=me) and "Unassigned" (owner=unassigned).
      const ownerFilter = event.queryStringParameters?.['owner'];
      if (ownerFilter && ownerFilter !== 'me' && ownerFilter !== 'unassigned') {
        return badRequest('owner must be "me" or "unassigned"');
      }
      const result = await ddb.send(
        new QueryCommand({
          TableName: TABLE_NAME,
          IndexName: 'GSI1',
          KeyConditionExpression: 'GSI1PK = :pk',
          ExpressionAttributeValues: { ':pk': caseGsi1PkOpenByOrg(orgId) },
          ScanIndexForward: true,
        }),
      );
      let cases = (result.Items as CaseRecord[] | undefined) ?? [];
      if (statusFilter) cases = cases.filter((c) => c.state === statusFilter);
      if (channelFilter) cases = cases.filter((c) => (c.channel ?? 'app') === channelFilter);
      if (ownerFilter === 'me') cases = cases.filter((c) => c.assignee_user_id === auth.userId);
      if (ownerFilter === 'unassigned') cases = cases.filter((c) => !c.assignee_user_id);
      const holidays = loadFallbackHolidaySet();
      const now = new Date();
      return ok({ cases: cases.map((c) => ({ ...toListView(c), ...ownerView(c, holidays, now) })) });
    }

    // No orgId supplied: "my cases" for the calling tenant, covering both
    // unlinked cases they own directly and linked cases via their pointer.
    const [unlinkedResult, pointerResult] = await Promise.all([
      ddb.send(
        new QueryCommand({
          TableName: TABLE_NAME,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': casePkByOwner(auth.userId), ':prefix': 'CASE#' },
        }),
      ),
      ddb.send(
        new QueryCommand({
          TableName: TABLE_NAME,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': tenantCasePointerPk(auth.userId), ':prefix': 'CASEPTR#' },
        }),
      ),
    ]);

    const unlinked = (unlinkedResult.Items as CaseRecord[] | undefined) ?? [];
    const pointers = (pointerResult.Items as Array<{ case_pk: string; case_sk: string }> | undefined) ?? [];
    let linked: CaseRecord[] = [];
    if (pointers.length > 0) {
      const batch = await ddb.send(
        new BatchGetCommand({
          RequestItems: { [TABLE_NAME]: { Keys: pointers.map((p) => ({ PK: p.case_pk, SK: p.case_sk })) } },
        }),
      );
      linked = (batch.Responses?.[TABLE_NAME] as CaseRecord[] | undefined) ?? [];
    }

    return ok({ cases: [...unlinked, ...linked].map(toListView) });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return badRequest(err.message);
    return serverError(err);
  }
}

function toListView(record: CaseRecord) {
  return {
    caseId: record.case_id,
    hazardType: record.hazard_type,
    // HL-001: always present; mapped from the legacy value for old cases.
    hazardCategory: hazardCategoryOf(record.hazard_category, record.hazard_type),
    reportedAsEmergency: record.reported_as_emergency ?? (record.hazard_type ? EMERGENCY_HAZARDS.has(record.hazard_type) : false),
    state: record.state,
    classification: record.classification,
    propertyId: record.property_id,
    mode: record.mode,
    channel: record.channel,
    // HL-002: when the landlord became aware (may be before the entry time).
    awarenessAt: record.awareness_at,
    nearestDueAt: record.nearest_due_at,
    createdAt: record.created_at,
  };
}
