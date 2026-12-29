/**
 * POST /cases/{caseId}/attachments/{attachmentId}/ai-check — runs the photo
 * quality check and writes the outcome to the ledger. AC-09: "Bedrock times
 * out -> Report is accepted; AI fields are empty; an ai_skipped event is
 * written." The attachment itself and the case report are ALREADY
 * persisted by the time this runs (confirm-attachment.ts), so this
 * handler's own failure can never block report submission — exactly the
 * ordering AC-09 requires.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { findCaseForCaller } from './get-case.js';
import { getMembership } from '../db/org-store.js';
import { requireCaseWrite } from '../auth/roles.js';
import { recordAiCheck } from '../db/attachment-store.js';
import { s3Client, UPLOAD_BUCKET } from '../db/s3-client.js';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { checkPhotoQuality } from '../ai/photo-quality-check.js';
import { appendCaseEvent } from '../db/case-store.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { badRequest, notFound, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    const attachmentId = event.pathParameters?.['attachmentId'];
    const s3Key = event.queryStringParameters?.['s3Key'];
    const mimeType = event.queryStringParameters?.['mimeType'];
    if (!caseId || !attachmentId || !s3Key || !mimeType) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) return notFound('case not found');

    await requireCaseWrite(getMembership, auth.userId, caseRecord.org_id); // HL-007: viewers get 403

    const object = await s3Client.send(new GetObjectCommand({ Bucket: UPLOAD_BUCKET, Key: s3Key }));
    const bytes = await object.Body!.transformToByteArray();
    const base64 = Buffer.from(bytes).toString('base64');

    const outcome = await checkPhotoQuality(attachmentId, base64, mimeType);

    const holidays = await loadHolidaySet();

    if (outcome.skipped) {
      await appendCaseEvent({
        caseId,
        orgId: caseRecord.org_id,
        ownerUserId: caseRecord.owner_user_id,
        eventType: 'ai_skipped',
        actorId: 'system',
        actorRole: 'system',
        at: new Date().toISOString(),
        payload: { feature: 'photo_check', attachmentId, reason: outcome.reason, modelId: outcome.modelId, promptVersion: outcome.promptVersion, inputHash: outcome.inputHash },
        holidays,
      });
      // AC-09: the report is still accepted; AI fields are simply absent.
      return ok({ skipped: true, reason: outcome.reason });
    }

    await recordAiCheck(caseId, attachmentId, outcome.result as unknown as Record<string, unknown>);
    await appendCaseEvent({
      caseId,
      orgId: caseRecord.org_id,
      ownerUserId: caseRecord.owner_user_id,
      eventType: 'ai_photo_check_completed',
      actorId: 'system',
      actorRole: 'system',
      at: new Date().toISOString(),
      payload: { feature: 'photo_check', attachmentId, result: outcome.result, modelId: outcome.modelId, promptVersion: outcome.promptVersion, inputHash: outcome.inputHash },
      holidays,
    });

    return ok({ skipped: false, result: outcome.result });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
