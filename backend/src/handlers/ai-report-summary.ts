/**
 * POST /cases/{caseId}/ai-summary — PRD section 7 item 2: staff-facing AI
 * report summary ("AI summary, check against photos").
 *
 * Idempotent and capped at one successful summary per report (PRD section
 * 7: "one summary per report"): if a summary is already stored it is
 * returned without another model call. Failed attempts are logged as
 * ai_skipped and retried at most MAX_ATTEMPTS times in total.
 *
 * Callable by the reporting tenant (the report wizard triggers it right
 * after photo upload so the summary is ready when staff open the case) and
 * by landlord staff. Only staff receive the summary text in the response.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { createHash } from 'node:crypto';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { findCaseForCaller } from './get-case.js';
import { appendCaseEvent, loadAllEvents } from '../db/case-store.js';
import { listAttachmentsForCase } from '../db/attachment-store.js';
import { ddb, TABLE_NAME } from '../db/client.js';
import { aiReportSummaryPk, aiReportSummarySk } from '../db/keys.js';
import { s3Client, UPLOAD_BUCKET } from '../db/s3-client.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { AI_MAX_IMAGE_BYTES, AI_SUPPORTED_IMAGE_TYPES } from '../ai/bedrock.js';
import { generateReportSummary, MAX_SUMMARY_PHOTOS, REPORT_SUMMARY_LABEL, type ReportAnswers, type SummaryPhoto } from '../ai/report-summary.js';
import { badRequest, notFound, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';

export const MAX_ATTEMPTS = 3;

export interface StoredReportSummary {
  readonly summary: string;
  readonly key_facts: readonly string[];
  readonly photo_observations: readonly string[];
  readonly model_id: string;
  readonly prompt_version: string;
  readonly generated_at: string;
  readonly photo_ids: readonly string[];
}

function view(stored: StoredReportSummary) {
  return {
    label: REPORT_SUMMARY_LABEL,
    summary: stored.summary,
    keyFacts: stored.key_facts,
    photoObservations: stored.photo_observations,
    modelId: stored.model_id,
    generatedAt: stored.generated_at,
    photoCount: stored.photo_ids.length,
  };
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) return notFound('case not found');
    // Staff-facing feature: unlinked (email) cases have no staff in the app.
    if (!caseRecord.org_id) return badRequest('AI summaries are only available for linked cases');

    const role = await requireMembership(getMembership, auth, caseRecord.org_id, ['admin', 'staff', 'tenant']);
    const isStaff = role !== 'tenant';
    const respond = (body: Record<string, unknown>) => ok(isStaff ? body : { status: body['status'] });

    const existing = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: aiReportSummaryPk(caseId), SK: aiReportSummarySk() } }));
    if (existing.Item) return respond({ status: 'ready', result: view(existing.Item as StoredReportSummary) });

    const events = await loadAllEvents(caseId);
    const attempts = events.filter((e) => e.event_type === 'ai_skipped' && e.payload['feature'] === 'report_summary').length;
    if (attempts >= MAX_ATTEMPTS) return respond({ status: 'unavailable', reason: 'max_attempts_reached' });

    const submitted = events.find((e) => e.event_type === 'submitted');
    if (!submitted) return badRequest('case has no submitted report');

    const attachments = (await listAttachmentsForCase(caseId))
      .filter((a) => AI_SUPPORTED_IMAGE_TYPES.has(a.mime) && a.size <= AI_MAX_IMAGE_BYTES)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, MAX_SUMMARY_PHOTOS);
    const photos: SummaryPhoto[] = await Promise.all(
      attachments.map(async (a) => {
        const object = await s3Client.send(new GetObjectCommand({ Bucket: UPLOAD_BUCKET, Key: a.s3_key }));
        const bytes = await object.Body!.transformToByteArray();
        return { attachmentId: a.attachment_id, mimeType: a.mime, base64: Buffer.from(bytes).toString('base64') };
      }),
    );

    const outcome = await generateReportSummary(submitted.payload as ReportAnswers, photos);
    const holidays = await loadHolidaySet();
    const common = { caseId, orgId: caseRecord.org_id, ownerUserId: caseRecord.owner_user_id, actorId: 'system', actorRole: 'system' as const, holidays };
    const provenance = { feature: 'report_summary', modelId: outcome.modelId, promptVersion: outcome.promptVersion, inputHash: outcome.inputHash, photoIds: outcome.photoIds };

    if (outcome.skipped || !outcome.result) {
      await appendCaseEvent({ ...common, eventType: 'ai_skipped', at: new Date().toISOString(), payload: { ...provenance, reason: outcome.reason } });
      return respond({ status: 'unavailable', reason: outcome.reason });
    }

    const generatedAt = new Date().toISOString();
    const stored: StoredReportSummary = {
      summary: outcome.result.summary,
      key_facts: outcome.result.key_facts,
      photo_observations: outcome.result.photo_observations,
      model_id: outcome.modelId,
      prompt_version: outcome.promptVersion,
      generated_at: generatedAt,
      photo_ids: outcome.photoIds,
    };
    try {
      await ddb.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: { PK: aiReportSummaryPk(caseId), SK: aiReportSummarySk(), entity_type: 'AI_REPORT_SUMMARY', case_id: caseId, org_id: caseRecord.org_id, ...stored },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    } catch (err) {
      // A concurrent request (tenant wizard + staff opening the case) already stored one: return that.
      if (err instanceof Error && err.name === 'ConditionalCheckFailedException') {
        const winner = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: aiReportSummaryPk(caseId), SK: aiReportSummarySk() } }));
        return respond({ status: 'ready', result: view(winner.Item as StoredReportSummary) });
      }
      throw err;
    }

    // Ledger: provenance plus a hash of the exact output, so the stored
    // summary can later be shown to be the one the model produced.
    const outputHash = createHash('sha256').update(JSON.stringify(outcome.result)).digest('hex');
    await appendCaseEvent({ ...common, eventType: 'ai_report_summary_completed', at: generatedAt, payload: { ...provenance, outputHash } });

    return respond({ status: 'ready', result: view(stored) });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    return serverError(err);
  }
}
