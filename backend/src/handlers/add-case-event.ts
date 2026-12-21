/**
 * POST /cases/{caseId}/events — Flow D's staff actions (classify, log
 * investigation, send summary, make safe, close) and Flow E/messaging
 * (comments). FR-08: "Case states and transitions... illegal transitions
 * rejected by the API." AC-15: rejected transitions write NO ledger event.
 *
 * This is a thin HTTP wrapper over db/case-store.ts's appendCaseEvent,
 * which is where the state-machine gate and the hash chain actually live —
 * kept thin deliberately so there is exactly one code path (not one per
 * event type) that can append to the ledger.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { appendCaseEvent, IllegalTransitionError, CaseNotFoundError } from '../db/case-store.js';
import { findCaseForCaller } from './get-case.js';
import { recomputeAndCacheDeadlines } from '../services/deadline-sync.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { badRequest, conflict, created, notFound, serverError, unauthenticated } from '../http/responses.js';
import type { ActorRole, CaseEventType } from '../domain/types.js';

const TENANT_ALLOWED_EVENTS: ReadonlySet<CaseEventType> = new Set([
  'comment_added',
  'tenant_confirmed',
  'tenant_disputed',
]);
const STAFF_ALLOWED_EVENTS: ReadonlySet<CaseEventType> = new Set([
  'classified',
  'investigation_logged',
  'summary_sent',
  'made_safe',
  'alt_accommodation_offered',
  'further_works_done',
  'staff_responded',
  'comment_added',
]);

interface AddEventBody {
  readonly eventType: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) return notFound('case not found');

    const body = JSON.parse(event.body ?? '{}') as AddEventBody;
    if (!body.eventType) return badRequest('eventType is required');
    const eventType = body.eventType as CaseEventType;

    // Role check: separate from, and in addition to, the ledger's own
    // event-type vocabulary — a tenant physically CANNOT submit a
    // "classified" event even though the state machine alone wouldn't stop
    // it from a schema standpoint, because classification is a staff
    // judgement call (PRD Flow D step 2), never the tenant's.
    let actorRole: ActorRole;
    if (caseRecord.org_id) {
      const role = await requireMembership(getMembership, auth, caseRecord.org_id, ['admin', 'staff', 'tenant']);
      if (role === 'tenant') {
        if (!TENANT_ALLOWED_EVENTS.has(eventType)) return badRequest(`tenants may not submit event type "${eventType}"`);
        actorRole = 'tenant';
      } else {
        if (!STAFF_ALLOWED_EVENTS.has(eventType)) return badRequest(`staff may not submit event type "${eventType}"`);
        actorRole = role === 'admin' ? 'landlord_admin' : 'landlord_staff';
      }
    } else {
      // Unlinked case: only the owning tenant can act on it at all.
      if (caseRecord.owner_user_id !== auth.userId) return notFound('case not found');
      if (!TENANT_ALLOWED_EVENTS.has(eventType)) return badRequest(`tenants may not submit event type "${eventType}"`);
      actorRole = 'tenant';
    }

    const holidays = await loadHolidaySet();

    const { event: appended, caseRecord: updatedCase } = await appendCaseEvent({
      caseId,
      orgId: caseRecord.org_id,
      ownerUserId: caseRecord.owner_user_id,
      eventType,
      actorId: auth.userId,
      actorRole,
      at: new Date().toISOString(),
      payload: body.payload ?? {},
      holidays,
    });

    await recomputeAndCacheDeadlines(caseId, caseRecord.org_id, caseRecord.owner_user_id, holidays);

    return created({ seq: appended.seq, hash: appended.hash, state: updatedCase.state });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ForbiddenError) return notFound('case not found');
    if (err instanceof CaseNotFoundError) return notFound('case not found');
    // AC-15: illegal transition -> rejected by the API, no event written.
    // appendCaseEvent already guaranteed nothing was written before this
    // throw; 409 Conflict is the correct HTTP semantics for "this request
    // is well-formed but incompatible with the resource's current state".
    if (err instanceof IllegalTransitionError) return conflict(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
