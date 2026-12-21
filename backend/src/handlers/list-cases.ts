/**
 * GET /cases — access patterns 1 & 2 combined: an org's open cases sorted
 * by nearest due date (FR-12 dashboard), or a tenant's own cases, chosen by
 * which identity the caller presents.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { QueryCommand, BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { caseGsi1PkOpenByOrg, casePkByOwner, tenantCasePointerPk } from '../db/keys.js';
import type { CaseRecord } from '../db/records.js';
import { badRequest, ok, serverError, unauthenticated } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.queryStringParameters?.['orgId'];

    if (orgId) {
      // FR-12: staff/admin dashboard view, sorted by nearest due date —
      // GSI1's sort key IS the due date, so ScanIndexForward:true gives the
      // ordering for free with no application-side sort.
      await requireMembership(getMembership, auth, orgId, ['admin', 'staff']);
      const statusFilter = event.queryStringParameters?.['status'];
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
      return ok({ cases: cases.map(toListView) });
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
    if (err instanceof ForbiddenError) return badRequest(err.message);
    return serverError(err);
  }
}

function toListView(record: CaseRecord) {
  return {
    caseId: record.case_id,
    hazardType: record.hazard_type,
    state: record.state,
    classification: record.classification,
    propertyId: record.property_id,
    nearestDueAt: record.nearest_due_at,
    createdAt: record.created_at,
  };
}
