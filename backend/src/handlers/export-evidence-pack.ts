/**
 * GET /cases/{caseId}/evidence-pack: HL-008 evidence pack v2 (FR-13, AC-13).
 *
 * Builds a ZIP (layout in `evidence-pack/build-pack.ts`): a plain-English
 * `timeline.pdf`, the photos and documents as uploaded, and a
 * `technical-proof/` folder (ledger, duties, the org's daily anchors
 * (HL-009), a manifest with every file's SHA-256, and `verify.html`, an
 * offline checker anyone can run without trusting HousingLedger).
 *
 * A pack with 10 photos can be far bigger than API Gateway's 6 MB response
 * limit, so the ZIP is written to the upload bucket under `evidence-packs/`
 * and the response carries a 5-minute presigned download URL
 * (DECISIONS.md D18). The export is recorded as an `evidence_pack_exported`
 * ledger event carrying the ZIP's SHA-256.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import { requireAuthContext, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { findCaseForCaller } from './get-case.js';
import { getMembership } from '../db/org-store.js';
import { actorRoleFor } from '../auth/roles.js';
import { loadAllEvents, appendCaseEvent } from '../db/case-store.js';
import { listPropertiesForOrg } from '../db/property-store.js';
import { listAttachmentsForCase } from '../db/attachment-store.js';
import { s3Client, UPLOAD_BUCKET } from '../db/s3-client.js';
import { caseHazardLabel, caseRefOf, openingEventOf, type CaseEvent } from '../domain/types.js';
import type { CaseEventRecord, CaseRecord } from '../db/records.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { computeDeadlines } from '../clock/rule-engine.js';
import { ruleSetByVersion } from '../clock/select-rule-set.js';
import { buildDutyTable } from '../evidence-pack/duty-table.js';
import { anchorDatesFromKeys, londonDateOf, selectAnchorDates, LATEST_ANCHORS, MAX_ANCHORS } from '../evidence-pack/anchors.js';
import { buildEvidencePack, PACK_SCHEMA_VERSION, type PackAnchor, type PackAttachment } from '../evidence-pack/build-pack.js';
import { VERIFIER_HTML } from '../evidence-pack/verifier-html.generated.js';
import { anchorObjectKey } from '../anchoring/anchor.js';
import { notFound, ok, serverError, unauthenticated, readOnly } from '../http/responses.js';

/** Unset locally (local/run.sh has no anchor bucket): the pack then says anchors weren't available. */
const ANCHOR_BUCKET = process.env['ANCHOR_BUCKET'] ?? '';
export const PACK_KEY_PREFIX = 'evidence-packs/';
const DOWNLOAD_URL_EXPIRY_SECONDS = 5 * 60;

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

async function readObject(bucket: string, key: string): Promise<Uint8Array | undefined> {
  try {
    const object = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return object.Body ? await object.Body.transformToByteArray() : undefined;
  } catch {
    return undefined;
  }
}

async function listAnchorKeys(orgId: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3Client.send(
      new ListObjectsV2Command({ Bucket: ANCHOR_BUCKET, Prefix: `anchors/${orgId}/`, ...(token ? { ContinuationToken: token } : {}) }),
    );
    for (const o of page.Contents ?? []) if (o.Key) keys.push(o.Key);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

async function loadAnchors(caseRecord: CaseRecord, events: readonly CaseEvent[]): Promise<{ anchors: PackAnchor[]; note: string }> {
  const orgId = caseRecord.org_id;
  if (!orgId) {
    return { anchors: [], note: 'This case is not held under a landlord organisation, so it is not in the daily anchors (DECISIONS.md D17).' };
  }
  if (!ANCHOR_BUCKET) return { anchors: [], note: 'Daily anchors are not available in this environment.' };
  const first = events[0];
  if (!first) return { anchors: [], note: 'The case has no ledger entries yet.' };

  let available: string[];
  try {
    available = anchorDatesFromKeys(orgId, await listAnchorKeys(orgId));
  } catch {
    return { anchors: [], note: 'The daily anchors could not be read when this pack was made.' };
  }
  const openedOn = londonDateOf(first.at);
  const onOrAfter = available.filter((d) => d >= openedOn);
  const chosen = selectAnchorDates(available, openedOn, events.map((e) => londonDateOf(e.at)));
  const loaded = await Promise.all(
    chosen.map(async (anchorDate) => ({ anchorDate, bytes: await readObject(ANCHOR_BUCKET, anchorObjectKey(orgId, anchorDate)) })),
  );
  const anchors = loaded.filter((a): a is PackAnchor => a.bytes !== undefined);
  const unreadable = loaded.length - anchors.length;
  const note =
    onOrAfter.length === 0
      ? 'No daily anchor has been written since this case opened. The next daily run will include it.'
      : `${anchors.length} of the ${onOrAfter.length} daily anchors written since the case opened (${openedOn}): the first one or two after each ledger entry, and the latest ${LATEST_ANCHORS}, up to ${MAX_ANCHORS}.` +
        (unreadable ? ` ${unreadable} could not be read.` : '');
  return { anchors, note };
}

async function loadAddress(caseRecord: CaseRecord): Promise<string[] | undefined> {
  if (!caseRecord.org_id || !caseRecord.property_id) return undefined;
  try {
    const property = (await listPropertiesForOrg(caseRecord.org_id)).find((p) => p.property_id === caseRecord.property_id);
    return property ? [...property.address_lines, property.postcode].filter(Boolean) : undefined;
  } catch {
    return undefined; // the address is a convenience; never block the export
  }
}

async function loadAttachments(caseId: string, events: readonly CaseEvent[]): Promise<PackAttachment[]> {
  const addedAt = new Map<string, number>();
  for (const e of events) {
    const id = e.payload['attachmentId'];
    if (e.event_type === 'attachment_added' && typeof id === 'string') addedAt.set(id, e.seq);
  }
  const records = await listAttachmentsForCase(caseId);
  return Promise.all(
    records.map(async (a) => ({
      attachmentId: a.attachment_id,
      mime: a.mime,
      addedAtSeq: addedAt.get(a.attachment_id),
      bytes: a.s3_key ? await readObject(UPLOAD_BUCKET, a.s3_key) : undefined,
    })),
  );
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const caseId = event.pathParameters?.['caseId'];
    if (!caseId) return notFound();

    const caseRecord = await findCaseForCaller(auth.userId, caseId);
    if (!caseRecord) return notFound('case not found');

    // HL-007: viewers may export packs; the audit event records who did.
    const membership = caseRecord.org_id ? await getMembership(auth.userId, caseRecord.org_id) : undefined;
    const actorRole = membership?.status === 'active' ? actorRoleFor(membership.role) : 'tenant';

    const generatedAt = new Date().toISOString();
    const events = (await loadAllEvents(caseId)).map(toDomainEvent);
    const holidays = await loadHolidaySet();

    // The duty table is the rule engine's own output (never a second calculation).
    const opening = openingEventOf(events);
    const versionInLog = opening?.payload['rule_set_version'];
    const ruleSet = ruleSetByVersion(typeof versionInLog === 'string' ? versionInLog : caseRecord.rule_set_version);
    const duties = buildDutyTable(computeDeadlines(ruleSet, events, holidays, new Date(generatedAt)));

    const [attachments, anchorResult, addressLines] = await Promise.all([loadAttachments(caseId, events), loadAnchors(caseRecord, events), loadAddress(caseRecord)]);

    const pack = await buildEvidencePack({
      caseId,
      caseRef: caseRefOf(caseId),
      orgId: caseRecord.org_id,
      hazardLabel: caseHazardLabel(caseRecord.hazard_type, caseRecord.hazard_category),
      ...(addressLines ? { addressLines } : {}),
      caseState: caseRecord.state,
      awarenessAt: caseRecord.awareness_at,
      ruleSetVersion: ruleSet.version,
      generatedAt,
      holidaySource: holidays.source,
      events,
      duties,
      attachments,
      anchors: anchorResult.anchors,
      anchorNote: anchorResult.note,
      verifierHtml: VERIFIER_HTML,
    });

    const key = `${PACK_KEY_PREFIX}${caseId}/${generatedAt.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.zip`;
    await s3Client.send(new PutObjectCommand({ Bucket: UPLOAD_BUCKET, Key: key, Body: pack.zip, ContentType: 'application/zip' }));
    const downloadUrl = await getSignedUrl(
      s3Client,
      new GetObjectCommand({ Bucket: UPLOAD_BUCKET, Key: key, ResponseContentDisposition: `attachment; filename="${pack.fileName}"` }),
      { expiresIn: DOWNLOAD_URL_EXPIRY_SECONDS },
    );

    // FR-13: the export itself is a ledger event, with the pack's hash, so a
    // pack produced in evidence can be matched to when and by whom it was made.
    const auditRecorded = await appendCaseEvent({
      caseId,
      orgId: caseRecord.org_id,
      ownerUserId: caseRecord.owner_user_id,
      eventType: 'evidence_pack_exported',
      actorId: auth.userId,
      actorRole,
      at: generatedAt,
      payload: {
        packFormat: PACK_SCHEMA_VERSION,
        packSha256: pack.packSha256,
        manifestSha256: pack.manifestSha256,
        chainValid: pack.chainValid,
        eventCount: events.length,
        attachmentCount: attachments.length,
        anchorCount: anchorResult.anchors.length,
        missingAttachmentCount: pack.missingAttachments.length,
      },
      holidays,
    })
      .then(() => true)
      .catch(() => false); // best-effort audit note; must never block the export itself

    return ok({
      downloadUrl,
      expiresInSeconds: DOWNLOAD_URL_EXPIRY_SECONDS,
      fileName: pack.fileName,
      sizeBytes: pack.zip.length,
      packSha256: pack.packSha256,
      chainValid: pack.chainValid,
      missingAttachments: pack.missingAttachments,
      anchorCount: anchorResult.anchors.length,
      auditRecorded,
      manifest: pack.manifest,
    });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return notFound('case not found');
    return serverError(err);
  }
}
