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
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { actorRoleFor } from '../auth/roles.js';
import { appendCaseEvent, IllegalTransitionError, CaseNotFoundError, loadAllEvents } from '../db/case-store.js';
import { checkReclassify } from '../state-machine/reclassify.js';
import { checkComplaintLink } from '../domain/complaint.js';
import { computeDeadlines } from '../clock/rule-engine.js';
import { ruleSetByVersion } from '../clock/select-rule-set.js';
import type { HolidaySet } from '../clock/bank-holidays.js';
import type { CaseEventRecord } from '../db/records.js';
import { findCaseForCaller } from './get-case.js';
import { recomputeAndCacheDeadlines } from '../services/deadline-sync.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { badRequest, conflict, created, notFound, serverError, unauthenticated, readOnly } from '../http/responses.js';
import { caseHazardLabel, caseRefOf, openingEventOf, type ActorRole, type CaseEventType } from '../domain/types.js';
import type { CaseRecord } from '../db/records.js';
import { getOrganisation } from '../db/org-store.js';
import { checkGiven, checkWorksCompleted, MAX_NOTICE_CHARS, openInvestigation } from '../domain/written-summary-rules.js';
import {
  checkRenderedText,
  londonLongDate,
  parseWrittenSummaryInput,
  renderWrittenSummary,
  WRITTEN_SUMMARY_TEMPLATE_VERSION,
} from '../notifications/written-summary-template.js';
import { contentHashOf } from '../notifications/written-summary-hash.js';

const TENANT_ALLOWED_EVENTS: ReadonlySet<CaseEventType> = new Set([
  'comment_added',
  'tenant_confirmed',
  'tenant_disputed',
]);
const STAFF_ALLOWED_EVENTS: ReadonlySet<CaseEventType> = new Set([
  'classified',
  'reclassified',
  'investigation_logged',
  'summary_sent',
  'works_completed_notice',
  'made_safe',
  'alt_accommodation_offered',
  'further_works_done',
  'spw_begun',
  'spw_steps_taken',
  'spw_completed',
  'staff_responded',
  'comment_added',
  'complaint_linked',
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
        actorRole = actorRoleFor(role);
      }
    } else {
      // Unlinked case: only the owning tenant can act on it at all.
      if (caseRecord.owner_user_id !== auth.userId) return notFound('case not found');
      if (!TENANT_ALLOWED_EVENTS.has(eventType)) return badRequest(`tenants may not submit event type "${eventType}"`);
      actorRole = 'tenant';
    }

    const holidays = await loadHolidaySet();
    const at = new Date().toISOString();

    let payload: Readonly<Record<string, unknown>> = body.payload ?? {};
    if (eventType === 'reclassified') {
      const events = await loadAllEvents(caseId);
      const check = checkReclassify(events, payload);
      if (!check.ok) return badRequest(check.message);
      payload = { ...check.payload, overdue_duties: overdueAfterReclassify(events, check.payload, at, holidays) };
    }
    // HL-011: a complaint reference only — never a complainant's name or
    // email (D12). Informational: it never moves the state machine and
    // never starts its own clock (roadmap "not in scope": no complaints
    // module, no complaint timescale clocks).
    if (eventType === 'complaint_linked') {
      const check = checkComplaintLink(payload, new Date(at));
      if (!check.ok) return badRequest(check.message);
      payload = { ...check.value };
    }
    // HL-005: the written summary and the works-completed notice are checked
    // and built here. A failed check is a 400 with NO ledger write.
    if (eventType === 'summary_sent' || eventType === 'works_completed_notice') {
      const events = await loadAllEvents(caseId);
      const built =
        eventType === 'summary_sent'
          ? await buildSummarySent(caseRecord, events, payload, auth.userId, at, holidays)
          : buildWorksCompletedNotice(events, payload, auth.userId, at, holidays);
      if (!built.ok) return badRequest(built.message, built.details);
      payload = built.payload;
    }

    const { event: appended, caseRecord: updatedCase } = await appendCaseEvent({
      caseId,
      orgId: caseRecord.org_id,
      ownerUserId: caseRecord.owner_user_id,
      eventType,
      actorId: auth.userId,
      actorRole,
      at,
      payload,
      holidays,
    });

    await recomputeAndCacheDeadlines(caseId, caseRecord.org_id, caseRecord.owner_user_id, holidays);

    return created({ seq: appended.seq, hash: appended.hash, state: updatedCase.state });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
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

/**
 * HL-015: statutory duties that are ALREADY overdue once the correction is
 * applied (clocks restart from the original awareness time, so a late
 * correction can land past a deadline). Recorded in the event payload so the
 * case visibly carries the flag; the deadline list also shows them as missed.
 */
function overdueAfterReclassify(
  events: readonly CaseEventRecord[],
  payload: Readonly<Record<string, unknown>>,
  at: string,
  holidays: HolidaySet,
): string[] {
  const opening = openingEventOf(events);
  const version = opening?.payload['rule_set_version'];
  const ruleSet = ruleSetByVersion(typeof version === 'string' ? version : undefined);
  const nextSeq = events.reduce((max, e) => Math.max(max, e.seq), -1) + 1;
  const hypothetical = [
    ...events,
    { ...(events[0] ?? { case_id: '', actor_id: '', actor_role: 'system' as const, prev_hash: '', hash: '' }), seq: nextSeq, event_type: 'reclassified' as const, at, payload },
  ];
  return computeDeadlines(ruleSet, hypothetical, holidays, new Date(at))
    .filter((d) => d.status === 'breached' && !d.isProductTarget)
    .map((d) => d.rule_id);
}

type Built =
  | { readonly ok: true; readonly payload: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly message: string; readonly details?: unknown };

/**
 * HL-005 `summary_sent`. The client sends the structured contents; the
 * server renders the letter from the government template, checks the
 * required contents ([G1] 7.1), refuses leftover [PLACEHOLDERS], and
 * records the "given" details ([G1] 7.3) plus a SHA-256 of the exact text.
 */
async function buildSummarySent(
  caseRecord: CaseRecord,
  events: readonly CaseEventRecord[],
  body: Readonly<Record<string, unknown>>,
  userId: string,
  at: string,
  holidays: HolidaySet,
): Promise<Built> {
  const investigation = openInvestigation(events);
  if (!investigation) return { ok: false, message: 'every logged investigation already has a written summary or a works-completed notice' };

  const parsed = parseWrittenSummaryInput(body);
  if (!parsed.ok) return { ok: false, message: parsed.errors[0]!, details: { errors: parsed.errors } };

  const given = checkGiven(body, { now: new Date(at), holidays, notBefore: investigation.at });
  if (!given.ok) return { ok: false, message: given.message };

  const org = caseRecord.org_id ? await getOrganisation(caseRecord.org_id) : undefined;
  const opening = openingEventOf(events);
  const { subject, text } = renderWrittenSummary(parsed.value, {
    caseRef: caseRefOf(caseRecord.case_id),
    hazardLabel: caseHazardLabel(caseRecord.hazard_type, caseRecord.hazard_category),
    reportedOn: londonLongDate(opening ? (typeof opening.payload['awarenessAt'] === 'string' ? (opening.payload['awarenessAt'] as string) : opening.at) : caseRecord.awareness_at),
    orgName: org?.name ?? 'Your landlord',
    letterDate: londonLongDate(given.value.givenAt),
  });
  const textErrors = checkRenderedText(text);
  if (textErrors.length > 0) return { ok: false, message: textErrors[0]!, details: { errors: textErrors } };

  const aiHash = body['ai_draft_output_hash'];
  return {
    ok: true,
    payload: {
      investigationSeq: investigation.seq,
      givenAt: given.value.givenAt,
      ...(given.value.givenAtReason ? { givenAtReason: given.value.givenAtReason } : {}),
      given_logged_late: given.value.loggedLate,
      method: given.value.method,
      givenBy: userId,
      templateVersion: WRITTEN_SUMMARY_TEMPLATE_VERSION,
      subject,
      // `summary` is the exact text given to the tenant; contentHash is its SHA-256.
      summary: text,
      contentHash: contentHashOf(text),
      contents: {
        hazardFound: parsed.value.hazardFound,
        ...(parsed.value.hazardLevel ? { hazardLevel: parsed.value.hazardLevel } : {}),
        actions: parsed.value.actions,
        ...(parsed.value.noActionReason ? { noActionReason: true } : {}),
      },
      ...(typeof aiHash === 'string' ? { ai_draft_output_hash: aiHash, ai_draft_edited: body['ai_draft_edited'] === true } : {}),
    },
  };
}

/**
 * HL-005 `works_completed_notice` ([G1] 7): no written summary is needed if
 * all required works were completed within 3 working days of the
 * investigation, but the tenant must still be told. Rejected if either the
 * safety work or the preventative work is not recorded as complete in time.
 */
function buildWorksCompletedNotice(
  events: readonly CaseEventRecord[],
  body: Readonly<Record<string, unknown>>,
  userId: string,
  at: string,
  holidays: HolidaySet,
): Built {
  const investigation = openInvestigation(events);
  if (!investigation) return { ok: false, message: 'every logged investigation already has a written summary or a works-completed notice' };
  const works = checkWorksCompleted(events, investigation, holidays);
  if (!works.ok) return { ok: false, message: works.message };
  const given = checkGiven(body, { now: new Date(at), holidays, notBefore: investigation.at });
  if (!given.ok) return { ok: false, message: given.message };
  const summary = typeof body['summary'] === 'string' ? body['summary'].trim() : '';
  if (!summary) return { ok: false, message: 'summary is required: what the tenant was told about the completed work' };
  if (summary.length > MAX_NOTICE_CHARS) return { ok: false, message: `summary must be at most ${MAX_NOTICE_CHARS} characters` };
  const textErrors = checkRenderedText(summary);
  if (textErrors.length > 0) return { ok: false, message: textErrors[0]! };
  return {
    ok: true,
    payload: {
      investigationSeq: works.value.investigationSeq,
      givenAt: given.value.givenAt,
      ...(given.value.givenAtReason ? { givenAtReason: given.value.givenAtReason } : {}),
      given_logged_late: given.value.loggedLate,
      method: given.value.method,
      givenBy: userId,
      summary,
      contentHash: contentHashOf(summary),
      safetyWorkAt: works.value.safetyWorkAt,
      preventativeWorkAt: works.value.preventativeWorkAt,
      windowEndsAt: works.value.windowEndsAt,
      written_summary: 'not_required_all_works_completed',
    },
  };
}
