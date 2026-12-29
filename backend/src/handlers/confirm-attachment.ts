/**
 * POST /cases/{caseId}/attachments/confirm — confirms a presigned upload
 * landed, computes the real sha256, and writes the `attachment_added`
 * ledger event (so the attachment is itself part of the chain's audit
 * trail, not just a side record).
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { findCaseForCaller } from './get-case.js';
import { confirmAttachmentUpload, AttachmentTooLargeError, AttachmentUploadMissingError } from '../db/attachment-store.js';
import { appendCaseEvent } from '../db/case-store.js';
import { getMembership } from '../db/org-store.js';
import { actorRoleFor, requireCaseWrite } from '../auth/roles.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { badRequest, created, notFound, serverError, unauthenticated, readOnly } from '../http/responses.js';
import type { ActorRole } from '../domain/types.js';

interface ConfirmBody {
  readonly attachmentId: string;
  readonly s3Key: string;
  readonly mimeType: string;
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();
    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) return notFound('case not found');

    const body = JSON.parse(event.body ?? '{}') as ConfirmBody;
    if (!body.attachmentId || !body.s3Key || !body.mimeType) {
      return badRequest('attachmentId, s3Key and mimeType are required');
    }

    // HL-007: checked before anything is written; a viewer gets 403.
    const role = await requireCaseWrite(getMembership, auth.userId, caseRecord.org_id);
    const attachment = await confirmAttachmentUpload(caseId, body.attachmentId, body.s3Key, body.mimeType, auth.userId);

    // No org role = the reporting tenant (linked case) or the owning tenant (unlinked).
    const actorRole: ActorRole = role ? actorRoleFor(role) : 'tenant';

    await appendCaseEvent({
      caseId,
      orgId: caseRecord.org_id,
      ownerUserId: caseRecord.owner_user_id,
      eventType: 'attachment_added',
      actorId: auth.userId,
      actorRole,
      at: new Date().toISOString(),
      payload: { attachmentId: attachment.attachment_id, sha256: attachment.sha256, mime: attachment.mime, size: attachment.size },
      holidays: await loadHolidaySet(),
    });

    return created({ attachmentId: attachment.attachment_id, sha256: attachment.sha256, size: attachment.size });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    if (err instanceof AttachmentTooLargeError) return badRequest(err.message);
    if (err instanceof AttachmentUploadMissingError) return badRequest(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
