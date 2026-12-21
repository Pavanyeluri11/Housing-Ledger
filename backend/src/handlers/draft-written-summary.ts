/**
 * POST /cases/{caseId}/written-summary/draft — FR-17 / PRD section 7 item 3:
 * an AI draft of the Awaab's Law written summary, built from the staff's
 * investigation notes. Staff-only.
 *
 * The draft is returned to the staff member to edit; it is NEVER sent to
 * the tenant by this route. Sending happens only when staff record
 * `summary_sent` (POST /cases/{caseId}/events) with their final text. The
 * ledger records that a draft was produced (model ID, prompt version, input
 * and output hashes) but not the draft text itself, so an unapproved draft
 * is never visible to the tenant through the event log.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createHash } from 'node:crypto';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { findCaseForCaller } from './get-case.js';
import { appendCaseEvent, loadAllEvents } from '../db/case-store.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { draftWrittenSummary, MAX_NOTES_CHARS } from '../ai/written-summary.js';
import { badRequest, conflict, notFound, ok, serverError, unauthenticated } from '../http/responses.js';
import type { HazardType } from '../domain/types.js';

const HAZARD_LABELS: Record<HazardType, string> = {
  damp_mould: 'Damp and mould',
  gas_smell: 'Gas smell',
  electrical_danger: 'Electrical danger',
  no_heating_hot_water: 'No heating or hot water',
  water_leak: 'Water leak',
  structural_danger: 'Structural danger',
  other_emergency: 'Other emergency',
};

const CLASSIFICATION_LABELS: Record<string, string> = {
  emergency: 'Emergency hazard',
  significant: 'Significant hazard',
  not_significant: 'Not significant (normal repair)',
};

/** Drafts are cheap but not free: cap per case so a stuck UI can't loop. */
export const MAX_DRAFTS_PER_CASE = 10;

const DATE_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord || !caseRecord.org_id) return notFound('case not found');
    const role = await requireMembership(getMembership, auth, caseRecord.org_id, ['admin', 'staff']);

    if (caseRecord.state !== 'investigated') {
      return conflict(`a written summary can only be drafted once the investigation is logged (case is "${caseRecord.state}")`);
    }

    const body = JSON.parse(event.body ?? '{}') as { staffNotes?: unknown };
    const staffNotes = typeof body.staffNotes === 'string' ? body.staffNotes.slice(0, MAX_NOTES_CHARS) : undefined;

    const events = await loadAllEvents(caseId);
    const drafts = events.filter((e) => e.event_type === 'ai_summary_drafted' || (e.event_type === 'ai_skipped' && e.payload['feature'] === 'written_summary'));
    if (drafts.length >= MAX_DRAFTS_PER_CASE) return conflict(`the draft limit of ${MAX_DRAFTS_PER_CASE} per case has been reached; write the summary directly`);

    const investigationNotes = events
      .filter((e) => e.event_type === 'investigation_logged')
      .map((e) => e.payload['findings'] ?? e.payload['note'])
      .filter((n): n is string => typeof n === 'string' && n.trim() !== '')
      .join('\n\n');
    if (!investigationNotes.trim() && !staffNotes?.trim()) {
      return badRequest('add investigation findings first: the draft is written only from staff notes');
    }

    const outcome = await draftWrittenSummary({
      caseRef: `HL-${caseId.slice(0, 8).toUpperCase()}`,
      hazardLabel: HAZARD_LABELS[caseRecord.hazard_type] ?? caseRecord.hazard_type,
      reportedOn: DATE_FMT.format(new Date(caseRecord.awareness_at)),
      ...(caseRecord.classification ? { classification: CLASSIFICATION_LABELS[caseRecord.classification] ?? caseRecord.classification } : {}),
      investigationNotes,
      ...(staffNotes ? { staffNotes } : {}),
    });

    const holidays = await loadHolidaySet();
    const provenance = { feature: 'written_summary', modelId: outcome.modelId, promptVersion: outcome.promptVersion, inputHash: outcome.inputHash };
    const common = {
      caseId,
      orgId: caseRecord.org_id,
      ownerUserId: caseRecord.owner_user_id,
      actorId: auth.userId,
      actorRole: role === 'admin' ? ('landlord_admin' as const) : ('landlord_staff' as const),
      at: new Date().toISOString(),
      holidays,
    };

    if (outcome.skipped || !outcome.result) {
      await appendCaseEvent({ ...common, eventType: 'ai_skipped', payload: { ...provenance, reason: outcome.reason } });
      return ok({ status: 'unavailable', reason: outcome.reason });
    }

    const outputHash = createHash('sha256').update(JSON.stringify(outcome.result)).digest('hex');
    await appendCaseEvent({ ...common, eventType: 'ai_summary_drafted', payload: { ...provenance, outputHash } });

    return ok({ status: 'ready', draft: { subject: outcome.result.subject, body: outcome.result.body, outputHash }, label: 'AI draft — edit before sending' });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ForbiddenError) return notFound('case not found');
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
