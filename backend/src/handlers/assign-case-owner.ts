/**
 * POST /cases/{caseId}/owner { assigneeUserId } — HL-007 case ownership.
 *
 * Admin or staff of the case's org may make any active admin/staff member
 * of the same org the owner (including themselves: "Assign to me"). A viewer
 * gets 403; a tenant or a different org gets 404. The ledger records a
 * `case_owner_assigned` event (user ids only) through appendCaseEvent(),
 * which also caches the owner on the case record for the queue filters.
 * When a statutory duty is already missed, the event says so, and the
 * timeline shows it.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { actorRoleFor, canOwnCases, WRITE_ROLES } from '../auth/roles.js';
import { getMembership } from '../db/org-store.js';
import { appendCaseEvent, CaseNotFoundError, IllegalTransitionError, loadAllEvents } from '../db/case-store.js';
import { findCaseForCaller } from './get-case.js';
import { buildAssignmentPayload } from '../domain/case-ownership.js';
import { isOpenState } from '../state-machine/case-state-machine.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { badRequest, conflict, created, notFound, readOnly, serverError, unauthenticated } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord || !caseRecord.org_id) return notFound('case not found');
    const role = await requireMembership(getMembership, auth, caseRecord.org_id, WRITE_ROLES);

    const body = JSON.parse(event.body ?? '{}') as { assigneeUserId?: unknown };
    if (typeof body !== 'object' || body === null) return badRequest('request body must be a JSON object');
    const assigneeUserId = typeof body.assigneeUserId === 'string' ? body.assigneeUserId.trim() : '';
    if (!assigneeUserId) return badRequest('assigneeUserId is required');
    if (!isOpenState(caseRecord.state)) return conflict('a closed case cannot be given a new owner');

    // The new owner must be an active admin or staff member of THIS org.
    const assignee = await getMembership(assigneeUserId, caseRecord.org_id);
    if (!assignee || assignee.status !== 'active' || !canOwnCases(assignee.role)) {
      return badRequest('the owner must be an active admin or staff member of this organisation');
    }

    const holidays = await loadHolidaySet();
    const at = new Date();
    const events = await loadAllEvents(caseId);
    const built = buildAssignmentPayload(events, assigneeUserId, at, holidays);
    if (!built.ok) return conflict(built.message);

    const { event: appended } = await appendCaseEvent({
      caseId,
      orgId: caseRecord.org_id,
      ownerUserId: undefined,
      eventType: 'case_owner_assigned',
      actorId: auth.userId,
      actorRole: actorRoleFor(role),
      at: at.toISOString(),
      payload: { ...built.payload },
      holidays,
    });

    return created({ seq: appended.seq, hash: appended.hash, assigneeUserId, afterMissedDeadline: built.payload.after_missed_deadline });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    if (err instanceof CaseNotFoundError) return notFound('case not found');
    if (err instanceof IllegalTransitionError) return conflict(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
