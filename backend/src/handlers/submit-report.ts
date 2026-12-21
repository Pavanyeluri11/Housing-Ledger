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
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { casePkByOrg, casePkByOwner, caseSk, tenantCasePointerPk, tenantCasePointerSk } from '../db/keys.js';
import type { CaseRecord } from '../db/records.js';
import { appendCaseEvent } from '../db/case-store.js';
import { badRequest, created, serverError, unauthenticated } from '../http/responses.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { AWAAB_PHASE_1_RULE_SET } from '../clock/rule-sets/awaab-phase-1.js';
import { recomputeAndCacheDeadlines } from '../services/deadline-sync.js';
import { writeCaseLookupPointer } from '../services/case-lookup.js';
import { EMERGENCY_HAZARDS, type HazardType } from '../domain/types.js';

const VALID_HAZARDS: ReadonlySet<string> = new Set([
  'damp_mould',
  'gas_smell',
  'electrical_danger',
  'no_heating_hot_water',
  'water_leak',
  'structural_danger',
  'other_emergency',
]);

interface SubmitReportBody {
  readonly hazardType: string;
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

    if (!body.hazardType || !VALID_HAZARDS.has(body.hazardType)) {
      return badRequest('hazardType is required and must be one of the recognised hazard types');
    }
    if (!body.orgId && !body.unlinkedRepairsEmail) {
      return badRequest('either orgId (linked mode) or unlinkedRepairsEmail (unlinked mode) is required');
    }

    const caseId = randomUUID();
    const nowIso = new Date().toISOString();
    const hazardType = body.hazardType as HazardType;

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
      hazard_type: hazardType,
      state: 'draft',
      awareness_at: nowIso,
      rule_set_version: AWAAB_PHASE_1_RULE_SET.version,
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
        hazard_type: hazardType,
        room: body.room,
        area_size: body.areaSize,
        duration: body.duration,
        getting_worse: body.gettingWorse ?? false,
        higher_health_risk: body.higherHealthRisk ?? false,
        description: body.description ?? '',
        is_emergency_hazard: EMERGENCY_HAZARDS.has(hazardType),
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
    await recomputeAndCacheDeadlines(caseId, orgId, ownerUserId, holidays);

    return created({ caseId, state: 'reported', awarenessAt: nowIso });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ForbiddenError) return badRequest(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
