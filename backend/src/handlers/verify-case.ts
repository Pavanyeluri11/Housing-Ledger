/**
 * GET /cases/{caseId}/verify — FR-10: "a 'verify' endpoint recomputes the
 * chain and returns pass or fail with the first event that broke." Also
 * checks every attachment's stored sha256 against a fresh read of the S3
 * object (AC-07: "Photo file replaced in S3 -> ... /verify flags any hash
 * mismatch").
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { requireAuthContext, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { loadAllEvents } from '../db/case-store.js';
import { listAttachmentsForCase } from '../db/attachment-store.js';
import { s3Client, UPLOAD_BUCKET } from '../db/s3-client.js';
import { findCaseForCaller } from './get-case.js';
import { verifyChain } from '../ledger/hash-chain.js';
import type { CaseEvent } from '../domain/types.js';
import type { CaseEventRecord } from '../db/records.js';
import { notFound, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';
import { contentHashOf } from '../notifications/written-summary-hash.js';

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
    const chainResult = verifyChain(records.map(toDomainEvent));

    const attachments = await listAttachmentsForCase(caseId);
    const attachmentResults = await Promise.all(
      attachments.map(async (attachment) => {
        try {
          const object = await s3Client.send(new GetObjectCommand({ Bucket: UPLOAD_BUCKET, Key: attachment.s3_key }));
          const bytes = await object.Body!.transformToByteArray();
          const freshHash = createHash('sha256').update(bytes).digest('hex');
          return { attachmentId: attachment.attachment_id, valid: freshHash === attachment.sha256 };
        } catch {
          return { attachmentId: attachment.attachment_id, valid: false };
        }
      }),
    );

    const allAttachmentsValid = attachmentResults.every((r) => r.valid);

    // HL-005: each written summary / works-completed notice carries the
    // SHA-256 of the exact text given to the tenant. Re-hash and compare.
    const summaryResults = records
      .filter((r) => (r.event_type === 'summary_sent' || r.event_type === 'works_completed_notice') && typeof r.payload['contentHash'] === 'string')
      .map((r) => ({
        seq: r.seq,
        valid: typeof r.payload['summary'] === 'string' && contentHashOf(r.payload['summary']) === r.payload['contentHash'],
      }));
    const allSummariesValid = summaryResults.every((r) => r.valid);

    return ok({
      caseId,
      chain: chainResult.valid
        ? { valid: true }
        : { valid: false, firstBrokenSeq: chainResult.firstBrokenSeq, reason: chainResult.reason },
      attachments: attachmentResults,
      summaries: summaryResults,
      overallValid: chainResult.valid && allAttachmentsValid && allSummariesValid,
    });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    return serverError(err);
  }
}
