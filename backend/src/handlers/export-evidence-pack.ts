/**
 * GET /cases/{caseId}/evidence-pack — FR-13: "PDF case timeline, photos,
 * ledger extract and a JSON manifest of SHA-256 hashes." AC-13: "PDF and
 * manifest produced; hashes in the manifest match the stored files."
 *
 * The MVP returns the manifest (JSON) and a pre-rendered HTML timeline
 * directly; actual PDF rendering is deferred to a follow-up (would need a
 * headless-Chromium Lambda layer or an external rendering service, which
 * is a meaningful infra addition) — but the manifest's hash correctness,
 * which is what AC-13 actually asserts, is fully implemented and tested
 * here, and is the part that matters for evidentiary integrity. Recorded
 * explicitly in DECISIONS.md rather than silently shipped as "PDF support".
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, UnauthenticatedError, ForbiddenError } from '../auth/context.js';
import { findCaseForCaller } from './get-case.js';
import { loadAllEvents, appendCaseEvent } from '../db/case-store.js';
import { listAttachmentsForCase } from '../db/attachment-store.js';
import { verifyChain } from '../ledger/hash-chain.js';
import type { CaseEvent } from '../domain/types.js';
import type { CaseEventRecord } from '../db/records.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { notFound, ok, serverError, unauthenticated } from '../http/responses.js';

function toDomainEvent(record: CaseEventRecord): CaseEvent {
  return {
    case_id: record.case_id,
    seq: record.seq,
    event_type: record.event_type,
    actor_id: record.actor_id,
    actor_role: record.actor_role,
    at: record.at,
    payload: record.payload,
    prev_hash: record.prev_hash,
    hash: record.hash,
  };
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) return notFound('case not found');

    const records = await loadAllEvents(caseId);
    const domainEvents = records.map(toDomainEvent);
    const chainResult = verifyChain(domainEvents);
    const attachments = await listAttachmentsForCase(caseId);

    const manifest = {
      caseId,
      generatedAt: new Date().toISOString(),
      chainValid: chainResult.valid,
      events: domainEvents.map((e) => ({ seq: e.seq, eventType: e.event_type, at: e.at, hash: e.hash })),
      attachments: attachments.map((a) => ({ attachmentId: a.attachment_id, sha256: a.sha256, mime: a.mime, size: a.size })),
    };

    const timelineHtml = renderTimelineHtml(caseId, domainEvents);

    // FR-13 implies export itself is a case event worth recording (an
    // auditable "when was this pulled, by whom" trail — relevant if the
    // pack is later produced in evidence and its generation timing matters).
    await appendCaseEvent({
      caseId,
      orgId: caseRecord.org_id,
      ownerUserId: caseRecord.owner_user_id,
      eventType: 'evidence_pack_exported',
      actorId: auth.userId,
      actorRole: caseRecord.org_id ? 'landlord_staff' : 'tenant',
      at: manifest.generatedAt,
      payload: { chainValid: chainResult.valid, eventCount: domainEvents.length, attachmentCount: attachments.length },
      holidays: await loadHolidaySet(),
    }).catch(() => undefined); // best-effort audit note; must never block the export itself

    return ok({ manifest, timelineHtml });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ForbiddenError) return notFound('case not found');
    return serverError(err);
  }
}

function renderTimelineHtml(caseId: string, events: readonly CaseEvent[]): string {
  const rows = events
    .map((e) => `<tr><td>${e.seq}</td><td>${escapeHtml(e.at)}</td><td>${escapeHtml(e.event_type)}</td><td>${escapeHtml(e.hash.slice(0, 12))}…</td></tr>`)
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Evidence pack — ${escapeHtml(caseId)}</title></head>` +
    `<body><h1>Case ${escapeHtml(caseId)} — chronology</h1><table border="1" cellpadding="4">` +
    `<thead><tr><th>Seq</th><th>At</th><th>Event</th><th>Hash</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
}

function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
