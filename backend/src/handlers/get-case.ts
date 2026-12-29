/**
 * GET /cases/{caseId} — PRD access pattern "Ledger events for a case" (via
 * its sibling handler get-case-events.ts) plus the case's own current
 * state/classification/metadata.
 *
 * AC-08: "Staff user of organisation A requests a case of organisation B ->
 * 404 response, and the attempt is logged." This handler is where that is
 * enforced: org_id comes ONLY from the caller's verified membership, a case
 * is looked up by (that org_id, caseId), and DynamoDB's own key structure
 * makes a cross-org case id literally a different partition — there is no
 * row to find, so a genuinely wrong-org request produces a structural
 * "not found", not a filtered "found but blocked" response that would leak
 * existence.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { requireAuthContext, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership, listMembershipsForUser } from '../db/org-store.js';
import { READ_ROLES } from '../auth/roles.js';
import { isUnassignedOverdue } from '../domain/case-ownership.js';
import { isOpenState } from '../state-machine/case-state-machine.js';
import { loadFallbackHolidaySet, type HolidaySet } from '../clock/bank-holidays.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { casePkByOrg, casePkByOwner, caseSk, deadlinePk, tenantCasePointerPk, tenantCasePointerSk } from '../db/keys.js';
import { EMERGENCY_HAZARDS, hazardCategoryOf } from '../domain/types.js';
import type { CaseRecord, DeadlineRecord } from '../db/records.js';
import { notFound, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) {
      // Deliberately logged with structured fields (case_id + the
      // REQUESTING user — never a name/email) so the AC-08 "attempt is
      // logged" requirement is satisfiable from CloudWatch Logs without
      // ever having confirmed to the caller whether the case exists.
      console.warn(JSON.stringify({ event: 'case_access_denied_or_not_found', case_id: caseId, requested_by: auth.userId }));
      return notFound('case not found');
    }

    // The checked-in holiday list is enough for the display-only "unassigned" flag (no network call on reads).
    const holidays = loadFallbackHolidaySet();
    const [deadlines, membership] = await Promise.all([
      loadDeadlineViews(caseId),
      caseRecord.org_id ? getMembership(auth.userId, caseRecord.org_id) : Promise.resolve(undefined),
    ]);
    // HL-007: owner details are for the landlord's people only, not the tenant.
    const isLandlord = membership?.status === 'active' && READ_ROLES.includes(membership.role);
    return ok({
      case: {
        ...toCaseView(caseRecord),
        ...(isLandlord ? { ...ownerView(caseRecord, holidays), viewerRole: membership.role } : {}),
        deadlines,
      },
    });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    return serverError(err);
  }
}

/**
 * Resolves a case ONLY through paths the caller's verified memberships
 * actually permit: their own unlinked cases (by their own user id), their
 * own tenant-reported cases (via the per-tenant pointer item), or any case
 * belonging to an org they have an active staff/admin membership of. No
 * path here accepts an org_id or owning user id supplied by the request —
 * every candidate PK comes from `auth` or from `listMembershipsForUser`.
 */
async function findCaseForCaller(userId: string, caseId: string): Promise<CaseRecord | undefined> {
  // 1. Unlinked case the caller owns directly.
  const ownUnlinked = await ddb.send(
    new GetCommand({ TableName: TABLE_NAME, Key: { PK: casePkByOwner(userId), SK: caseSk(caseId) } }),
  );
  if (ownUnlinked.Item) return ownUnlinked.Item as CaseRecord;

  // 2. A linked case this user reported, via their tenant pointer.
  const pointer = await ddb.send(
    new GetCommand({ TableName: TABLE_NAME, Key: { PK: tenantCasePointerPk(userId), SK: tenantCasePointerSk(caseId) } }),
  );
  if (pointer.Item) {
    const p = pointer.Item as { case_pk: string; case_sk: string };
    const linked = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: p.case_pk, SK: p.case_sk } }));
    if (linked.Item) return linked.Item as CaseRecord;
  }

  // 3. A case belonging to any org this user is an active staff/admin/viewer
  // member of (landlord staff workflow, Flow D; HL-007 read-only viewers).
  // What each role may DO with the case is checked by the calling handler.
  const memberships = await listMembershipsForUser(userId);
  for (const membership of memberships) {
    if (membership.status !== 'active' || !READ_ROLES.includes(membership.role)) continue;
    const result = await ddb.send(
      new GetCommand({ TableName: TABLE_NAME, Key: { PK: casePkByOrg(membership.org_id), SK: caseSk(caseId) } }),
    );
    if (result.Item) return result.Item as CaseRecord;
  }

  return undefined;
}

/**
 * HL-001: the cached deadline rows (recomputed from the ledger on every
 * event by services/deadline-sync.ts), so the UI can show each deadline's
 * rule set, source link and product-target label.
 */
async function loadDeadlineViews(caseId: string) {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': deadlinePk(caseId), ':prefix': 'DEADLINE#' },
    }),
  );
  return ((result?.Items as DeadlineRecord[] | undefined) ?? [])
    .filter((d) => d.entity_type === 'DEADLINE' && d.status !== 'superseded')
    .map((d) => ({
      ruleId: d.rule_id,
      description: d.description,
      dueAt: d.due_at,
      status: d.status,
      isProductTarget: d.is_product_target,
      ruleSetVersion: d.rule_set_version,
      sourceUrl: d.source_url,
      sourceSection: d.source_section,
      needsLegalConfirmation: d.needs_legal_confirmation ?? false,
    }))
    .sort((a, b) => (a.dueAt < b.dueAt ? -1 : a.dueAt > b.dueAt ? 1 : 0));
}

/** HL-007: the owner fields shown on the case and in the queue. */
export function ownerView(record: CaseRecord, holidays: HolidaySet, now: Date = new Date()) {
  return {
    assigneeUserId: record.assignee_user_id,
    assignedAt: record.assigned_at,
    unassignedOverdue: isUnassignedOverdue({ ...record, isOpen: Boolean(record.org_id) && isOpenState(record.state) }, now, holidays),
  };
}

function toCaseView(record: CaseRecord) {
  return {
    caseId: record.case_id,
    orgId: record.org_id,
    propertyId: record.property_id,
    mode: record.mode,
    channel: record.channel,
    hazardType: record.hazard_type,
    // HL-001: always present; mapped from the legacy value for old cases.
    hazardCategory: hazardCategoryOf(record.hazard_category, record.hazard_type),
    reportedAsEmergency: record.reported_as_emergency ?? (record.hazard_type ? EMERGENCY_HAZARDS.has(record.hazard_type) : false),
    state: record.state,
    classification: record.classification,
    awarenessAt: record.awareness_at,
    ruleSetVersion: record.rule_set_version,
    nearestDueAt: record.nearest_due_at,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

export { findCaseForCaller };
