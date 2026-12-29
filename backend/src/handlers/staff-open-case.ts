/**
 * POST /orgs/{orgId}/cases — HL-002: staff log a hazard report that reached
 * the landlord by any route (phone, letter, visit, contractor, letter of
 * claim, Ombudsman...). The legal clock starts when the landlord became
 * aware ([G1] section 4), so the clocks count from the staff-entered
 * `awarenessAt`, not from when it was typed in. Both times go in the
 * `case_opened` ledger event, so late logging is visible, never hidden.
 *
 * org_id comes from the path and is checked against the caller's verified
 * membership (D5); nothing in the body can choose the org. A property that
 * isn't in that org is a 404, logged like AC-08.
 *
 * No email is sent: the case may have no tenant account, and the address is
 * never guessed (DECISIONS.md D14).
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { randomUUID } from 'node:crypto';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { casePkByOrg, caseSk, propertyPk, propertySk } from '../db/keys.js';
import type { CaseRecord, PropertyRecord } from '../db/records.js';
import { appendCaseEvent } from '../db/case-store.js';
import { badRequest, created, notFound, serverError, unauthenticated, readOnly } from '../http/responses.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { selectRuleSet } from '../clock/select-rule-set.js';
import { recomputeAndCacheDeadlines } from '../services/deadline-sync.js';
import { writeCaseLookupPointer } from '../services/case-lookup.js';
import { actorRoleFor, WRITE_ROLES } from '../auth/roles.js';
import { checkStaffReport, type StaffReportBody } from '../domain/staff-report.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  const orgId = event.pathParameters?.['orgId'];
  let requestedBy: string | undefined;
  try {
    const auth = requireAuthContext(event);
    requestedBy = auth.userId;
    if (!orgId) return notFound();

    let role;
    try {
      role = await requireMembership(getMembership, auth, orgId, WRITE_ROLES);
    } catch (err) {
      if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) {
        console.warn(JSON.stringify({ event: 'staff_open_case_denied', org_id: orgId, requested_by: auth.userId, reason: 'not_staff_of_org' }));
        return notFound('property not found');
      }
      throw err;
    }

    const body = JSON.parse(event.body ?? '{}') as StaffReportBody;
    if (typeof body !== 'object' || body === null) return badRequest('request body must be a JSON object');
    const propertyId = typeof body.propertyId === 'string' ? body.propertyId.trim() : '';
    if (!propertyId) return badRequest('propertyId is required');

    // The property must belong to THIS org: a different org's property is a
    // different partition, so it simply isn't found.
    const propertyResult = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: propertyPk(orgId), SK: propertySk(propertyId) } }));
    const property = propertyResult.Item as PropertyRecord | undefined;
    if (!property || property.org_id !== orgId) {
      console.warn(JSON.stringify({ event: 'staff_open_case_denied', org_id: orgId, property_id: propertyId, requested_by: auth.userId, reason: 'property_not_in_org' }));
      return notFound('property not found');
    }

    const holidays = await loadHolidaySet();
    const now = new Date();
    const check = checkStaffReport(body, { now, holidays, propertyAddedAt: property.created_at });
    if (!check.ok) return badRequest(check.message);
    const report = check.report;

    const caseId = randomUUID();
    const enteredAt = now.toISOString();
    // Transitional provisions [G1] section 12: the rule set follows the
    // awareness time, which here is the staff-entered one.
    const ruleSet = selectRuleSet(new Date(report.awarenessAt), report.hazardCategory);
    const actorRole = actorRoleFor(role);

    const caseRecord: CaseRecord = {
      PK: casePkByOrg(orgId),
      SK: caseSk(caseId),
      entity_type: 'CASE',
      case_id: caseId,
      org_id: orgId,
      property_id: propertyId,
      mode: 'staff_logged',
      channel: report.channel,
      hazard_category: report.hazardCategory,
      reported_as_emergency: report.reportedAsEmergency,
      state: 'draft',
      awareness_at: report.awarenessAt,
      rule_set_version: ruleSet.version,
      reported_by_user_id: auth.userId,
      created_at: enteredAt,
      updated_at: enteredAt,
    };
    await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: caseRecord, ConditionExpression: 'attribute_not_exists(PK)' }));
    await writeCaseLookupPointer(caseRecord);

    // The event's `at` is the entry time; the clocks read `awarenessAt` from
    // the payload (rule-engine.ts, awarenessAtOf in domain/types.ts).
    await appendCaseEvent({
      caseId,
      orgId,
      ownerUserId: undefined,
      eventType: 'case_opened',
      actorId: auth.userId,
      actorRole,
      at: enteredAt,
      payload: {
        channel: report.channel,
        reportedBy: report.reportedBy,
        awarenessAt: report.awarenessAt,
        enteredAt,
        ...(report.awarenessReason ? { awarenessReason: report.awarenessReason } : {}),
        logged_late: report.loggedLate,
        rule_set_version: ruleSet.version,
        property_id: propertyId,
        hazard_category: report.hazardCategory,
        reported_as_emergency: report.reportedAsEmergency,
        description: report.description,
        getting_worse: report.householdFlags.gettingWorse,
        higher_health_risk: report.householdFlags.higherHealthRisk,
        previously_reported: report.householdFlags.previouslyReported,
      },
      holidays,
    });

    const deadlines = await recomputeAndCacheDeadlines(caseId, orgId, undefined, holidays);

    return created({
      caseId,
      state: 'reported',
      awarenessAt: report.awarenessAt,
      enteredAt,
      ruleSetVersion: ruleSet.version,
      deadlines: deadlines.map((d) => ({ ruleId: d.rule_id, dueAt: d.due_at, status: d.status, isProductTarget: d.is_product_target })),
    });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    console.error(JSON.stringify({ event: 'staff_open_case_failed', org_id: orgId, requested_by: requestedBy }));
    return serverError(err);
  }
}
