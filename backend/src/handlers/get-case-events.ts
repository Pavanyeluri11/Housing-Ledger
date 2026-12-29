/**
 * GET /cases/{caseId}/events — access pattern 3: "Ledger events for a case,
 * in order of seq." Returns the full chronology, access-controlled by the
 * same org/ownership resolution as get-case.ts.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { loadAllEvents } from '../db/case-store.js';
import { findCaseForCaller } from './get-case.js';
import { notFound, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) return notFound('case not found');

    const events = await loadAllEvents(caseId);
    return ok({
      events: events.map((e) => ({
        seq: e.seq,
        eventType: e.event_type,
        actorId: e.actor_id,
        actorRole: e.actor_role,
        at: e.at,
        payload: e.payload,
        hash: e.hash,
        prevHash: e.prev_hash,
      })),
    });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    return serverError(err);
  }
}
