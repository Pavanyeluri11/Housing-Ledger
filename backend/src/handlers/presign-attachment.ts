/**
 * POST /cases/{caseId}/attachments/presign — FR-06.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { findCaseForCaller } from './get-case.js';
import { presignAttachmentUpload, UnsupportedMimeTypeError, TooManyAttachmentsError, InvalidChecksumError } from '../db/attachment-store.js';
import { badRequest, notFound, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';
import { getMembership } from '../db/org-store.js';
import { requireCaseWrite } from '../auth/roles.js';

interface PresignBody {
  readonly mimeType: string;
  readonly checksumSha256: string;
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();
    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) return notFound('case not found');

    const body = JSON.parse(event.body ?? '{}') as PresignBody;
    if (!body.mimeType) return badRequest('mimeType is required');
    if (!body.checksumSha256) return badRequest('checksumSha256 is required');

    // HL-002: staff and admins on an org case may also attach PDFs.
    // HL-007: a viewer may not upload (403); staff/admin may also attach PDFs.
    const role = await requireCaseWrite(getMembership, auth.userId, caseRecord.org_id);
    const isStaff = role === 'staff' || role === 'admin';
    const result = await presignAttachmentUpload({ caseId, mimeType: body.mimeType, checksumSha256: body.checksumSha256, allowDocuments: isStaff });
    return ok(result);
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    if (err instanceof UnsupportedMimeTypeError) return badRequest(err.message);
    if (err instanceof TooManyAttachmentsError) return badRequest(err.message);
    if (err instanceof InvalidChecksumError) return badRequest(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
