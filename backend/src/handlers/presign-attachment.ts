/**
 * POST /cases/{caseId}/attachments/presign — FR-06.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, UnauthenticatedError, ForbiddenError } from '../auth/context.js';
import { findCaseForCaller } from './get-case.js';
import { presignAttachmentUpload, UnsupportedMimeTypeError, TooManyAttachmentsError } from '../db/attachment-store.js';
import { badRequest, notFound, ok, serverError, unauthenticated } from '../http/responses.js';

interface PresignBody {
  readonly mimeType: string;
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

    const result = await presignAttachmentUpload({ caseId, mimeType: body.mimeType });
    return ok(result);
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ForbiddenError) return notFound('case not found');
    if (err instanceof UnsupportedMimeTypeError) return badRequest(err.message);
    if (err instanceof TooManyAttachmentsError) return badRequest(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
