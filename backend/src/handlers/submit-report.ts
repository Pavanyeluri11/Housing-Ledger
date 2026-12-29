/**
 * POST /cases — Flow C step 6: "On submission, the system sets the
 * awareness timestamp, starts the clocks (section 6), and emails a receipt
 * to the tenant with a case reference."
 *
 * Handles BOTH linked mode (org_id resolved from the tenant's membership)
 * and unlinked mode (owner_user_id = the tenant, no org at all) per PRD
 * section 2's registration flows and section 8's data-model note.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { randomUUID } from 'node:crypto';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { casePkByOrg, casePkByOwner, caseSk, tenantCasePointerPk, tenantCasePointerSk } from '../db/keys.js';
import type { CaseRecord } from '../db/records.js';
import { appendCaseEvent } from '../db/case-store.js';
import { badRequest, created, serverError, unauthenticated, readOnly } from '../http/responses.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { selectRuleSet } from '../clock/select-rule-set.js';
import { recomputeAndCacheDeadlines } from '../services/deadline-sync.js';
import { writeCaseLookupPointer } from '../services/case-lookup.js';
import { notifyNewReport } from '../services/report-notifications.js';
import {
  EMERGENCY_HAZARDS,
  HAZARD_CATEGORY_LABELS,
  LEGACY_HAZARD_TO_CATEGORY,
  isHazardCategory,
  type HazardCategory,
  type HazardType,
} from '../domain/types.js';

/** Legacy values, still accepted from older clients and mapped to a category (DECISIONS.md D11). */
const VALID_LEGACY_HAZARDS: ReadonlySet<string> = new Set(Object.keys(LEGACY_HAZARD_TO_CATEGORY));

interface SubmitReportBody {
  /** HL-001: what the hazard is. */
  readonly hazardCategory?: string;
  /** HL-001: the tenant's "I think this is an emergency" answer. Not a classification: staff still triage. */
  readonly reportedAsEmergency?: boolean;
  /** Legacy (pre-HL-001 clients). Used only if hazardCategory is absent. */
  readonly hazardType?: string;
  readonly orgId?: string; // linked mode: the tenant's org (validated against their membership)
  readonly unlinkedRepairsEmail?: string; // unlinked mode (Flow F)
  readonly propertyId?: string;
  readonly room?: string;
  readonly areaSize?: string;
  readonly duration?: string;
  readonly gettingWorse?: boolean;
  readonly higherHealthRisk?: boolean;
  readonly description?: string;
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const body = JSON.parse(event.body ?? '{}') as SubmitReportBody;

    let hazardCategory: HazardCategory;
    let legacyHazard: HazardType | undefined;
    if (body.hazardCategory !== undefined) {
      if (!isHazardCategory(body.hazardCategory)) {
        return badRequest('hazardCategory must be one of the recognised hazard categories');
      }
      hazardCategory = body.hazardCategory;
    } else if (body.hazardType && VALID_LEGACY_HAZARDS.has(body.hazardType)) {
      legacyHazard = body.hazardType as HazardType;
      hazardCategory = LEGACY_HAZARD_TO_CATEGORY[legacyHazard];
    } else {
      return badRequest('hazardCategory is required and must be one of the recognised hazard categories');
    }
    if (body.reportedAsEmergency !== undefined && typeof body.reportedAsEmergency !== 'boolean') {
      return badRequest('reportedAsEmergency must be true or false');
    }
    // other_hhsrs is emergency-only; old clients' legacy emergency values
    // keep their Phase 1 meaning (everything but damp_mould was an emergency).
    const reportedAsEmergency =
      body.reportedAsEmergency ??
      (hazardCategory === 'other_hhsrs' || (legacyHazard !== undefined && EMERGENCY_HAZARDS.has(legacyHazard)));
    if (!body.orgId && !body.unlinkedRepairsEmail) {
      return badRequest('either orgId (linked mode) or unlinkedRepairsEmail (unlinked mode) is required');
    }

    const caseId = randomUUID();
    const now = new Date();
    const nowIso = now.toISOString();
    // Transitional provisions [G1] section 12: the rule set follows the
    // awareness instant, which for a tenant report is submission time.
    const ruleSet = selectRuleSet(now, hazardCategory);

    let orgId: string | undefined;
    let ownerUserId: string | undefined;

    if (body.orgId) {
      // Linked mode: the tenant must hold an active membership of this org
      // — derived from the verified token via requireMembership, NEVER
      // trusted from the request body alone (PRD section 10).
      await requireMembership(getMembership, auth, body.orgId, ['tenant']);
      orgId = body.orgId;
    } else {
      ownerUserId = auth.userId;
    }

    const caseRecord: CaseRecord = {
      PK: orgId ? casePkByOrg(orgId) : casePkByOwner(ownerUserId!),
      SK: caseSk(caseId),
      entity_type: 'CASE',
      case_id: caseId,
      ...(orgId ? { org_id: orgId } : { owner_user_id: auth.userId }),
      ...(body.propertyId ? { property_id: body.propertyId } : {}),
      mode: orgId ? 'linked' : 'unlinked',
      ...(legacyHazard ? { hazard_type: legacyHazard } : {}),
      hazard_category: hazardCategory,
      reported_as_emergency: reportedAsEmergency,
      state: 'draft',
      awareness_at: nowIso,
      rule_set_version: ruleSet.version,
      reported_by_user_id: auth.userId,
      ...(body.unlinkedRepairsEmail ? { unlinked_repairs_email: body.unlinkedRepairsEmail } : {}),
      created_at: nowIso,
      updated_at: nowIso,
    };

    await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: caseRecord, ConditionExpression: 'attribute_not_exists(PK)' }));
    await writeCaseLookupPointer(caseRecord);

    const holidays = await loadHolidaySet();

    // First ledger event: draft -> reported via "submitted". PRD Flow C
    // step 6's "awareness timestamp" IS this event's `at` — every deadline
    // clock keyed `starts_on_event: 'awareness'` reads this exact instant.
    await appendCaseEvent({
      caseId,
      orgId,
      ownerUserId,
      eventType: 'submitted',
      actorId: auth.userId,
      actorRole: 'tenant',
      at: nowIso,
      payload: {
        ...(legacyHazard ? { hazard_type: legacyHazard } : {}),
        hazard_category: hazardCategory,
        reported_as_emergency: reportedAsEmergency,
        rule_set_version: ruleSet.version,
        room: body.room,
        area_size: body.areaSize,
        duration: body.duration,
        getting_worse: body.gettingWorse ?? false,
        higher_health_risk: body.higherHealthRisk ?? false,
        description: body.description ?? '',
        is_emergency_hazard: reportedAsEmergency,
      },
      holidays,
    });

    // Small pointer item (PRD access pattern 2: "Cases for a tenant"),
    // written alongside — never instead of — the case's primary item.
    await ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: tenantCasePointerPk(auth.userId),
          SK: tenantCasePointerSk(caseId),
          entity_type: 'CASE_POINTER',
          case_id: caseId,
          case_pk: caseRecord.PK,
          case_sk: caseRecord.SK,
        },
      }),
    );

    // Recomputes deadlines from the real event log and writes the cached
    // Deadline records AND the case's open-by-org GSI1 pointer (access
    // pattern 1), keyed by whichever deadline is nearest.
    const deadlines = await recomputeAndCacheDeadlines(caseId, orgId, ownerUserId, holidays);

    // HL-016: repairs-inbox alert + tenant receipt. Awaited so the Lambda
    // doesn't freeze mid-send, but it never throws and each send is capped
    // at a few seconds, so email can never block or fail the report.
    await notifyNewReport({
      caseId,
      orgId,
      ownerUserId,
      holidays,
      hazardLabel: HAZARD_CATEGORY_LABELS[hazardCategory],
      reportedAsEmergency,
      tenantUserId: auth.userId,
      ...(auth.email ? { tenantEmailFromToken: auth.email } : {}),
      deadlines,
    });

    return created({ caseId, state: 'reported', awarenessAt: nowIso, ruleSetVersion: ruleSet.version });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return badRequest(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
