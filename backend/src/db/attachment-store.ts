/**
 * Attachment repository and S3 presigned-upload helper.
 *
 * PRD FR-06: "Direct-to-S3 uploads using presigned URLs; JPEG, PNG and HEIC
 * accepted, up to 10 MB each and 10 per report; images converted and EXIF
 * location stripped." The presign/record split here is intentional: the
 * presigned PUT URL lets the browser upload straight to S3 (no Lambda in
 * the upload's data path, keeping cost and latency low), and a SEPARATE
 * confirm-upload step (handlers/confirm-attachment.ts) verifies the object
 * actually landed, computes its real sha256 server-side (never trusting a
 * client-supplied hash), and only then writes the Attachment ledger event —
 * mirroring the same "server computes the hash, not the client" principle
 * used for the ledger generally.
 */
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash, randomUUID } from 'node:crypto';
import { ddb, TABLE_NAME } from './client.js';
import { attachmentPk, attachmentSk } from './keys.js';
import type { AttachmentRecord } from './records.js';
import { s3Client, UPLOAD_BUCKET } from './s3-client.js';

export const ACCEPTED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/heic']);
/** HL-002: staff may also attach documents (a letter of claim, an email saved as PDF). Never sent to the AI. */
export const STAFF_DOCUMENT_MIME_TYPES = new Set(['application/pdf']);
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_ATTACHMENTS_PER_CASE = 10;
const PRESIGN_EXPIRY_SECONDS = 15 * 60; // PRD section 10: "15 minutes or less"
/** A base64 SHA-256 digest: 32 bytes is 43 characters plus one "=". */
const SHA256_BASE64 = /^[A-Za-z0-9+/]{43}=$/;

// The upload bucket uses Object Lock, and S3 refuses any PUT to an Object
// Lock bucket that carries no Content-MD5 or x-amz-checksum-* header. The
// browser therefore sends the file's SHA-256, and the presigned URL signs
// that header so S3 accepts only the exact file that was hashed. This client
// does not add the SDK's default CRC32 query value, which would describe an
// empty body rather than the file.
const presignClient = new S3Client({
  forcePathStyle: process.env['AWS_S3_FORCE_PATH_STYLE'] === 'true',
  requestChecksumCalculation: 'WHEN_REQUIRED',
});

export class InvalidChecksumError extends Error {}

export class UnsupportedMimeTypeError extends Error {}
export class TooManyAttachmentsError extends Error {}

export interface PresignUploadInput {
  readonly caseId: string;
  readonly mimeType: string;
  /** Base64 SHA-256 of the file, worked out by the browser before upload. */
  readonly checksumSha256: string;
  /** Staff/admin on an org case: PDFs are accepted as well as photos. */
  readonly allowDocuments?: boolean;
}

export async function presignAttachmentUpload(
  input: PresignUploadInput,
): Promise<{ attachmentId: string; s3Key: string; uploadUrl: string; uploadHeaders: Record<string, string>; expiresInSeconds: number }> {
  const isDocument = Boolean(input.allowDocuments) && STAFF_DOCUMENT_MIME_TYPES.has(input.mimeType);
  if (!ACCEPTED_MIME_TYPES.has(input.mimeType) && !isDocument) {
    throw new UnsupportedMimeTypeError(`${input.mimeType} is not accepted; allowed: jpeg, png, heic${input.allowDocuments ? ', pdf' : ''}`);
  }
  if (!SHA256_BASE64.test(input.checksumSha256)) {
    throw new InvalidChecksumError('checksumSha256 must be the base64 SHA-256 of the file');
  }
  const existing = await listAttachmentsForCase(input.caseId);
  if (existing.length >= MAX_ATTACHMENTS_PER_CASE) {
    throw new TooManyAttachmentsError(`case already has the maximum of ${MAX_ATTACHMENTS_PER_CASE} attachments`);
  }

  const attachmentId = randomUUID();
  const extension =
    input.mimeType === 'image/jpeg' ? 'jpg' : input.mimeType === 'image/png' ? 'png' : input.mimeType === 'application/pdf' ? 'pdf' : 'heic';
  const s3Key = `attachments/${input.caseId}/${attachmentId}.${extension}`;

  const uploadUrl = await getSignedUrl(
    presignClient,
    new PutObjectCommand({ Bucket: UPLOAD_BUCKET, Key: s3Key, ContentType: input.mimeType, ChecksumSHA256: input.checksumSha256 }),
    // Kept as a signed header (not a query value): the browser must send it,
    // and S3 checks it against the bytes it receives.
    { expiresIn: PRESIGN_EXPIRY_SECONDS, unhoistableHeaders: new Set(['x-amz-checksum-sha256']) },
  );

  // The browser must send these headers exactly as given.
  const uploadHeaders = { 'Content-Type': input.mimeType, 'x-amz-checksum-sha256': input.checksumSha256 };
  return { attachmentId, s3Key, uploadUrl, uploadHeaders, expiresInSeconds: PRESIGN_EXPIRY_SECONDS };
}

export class AttachmentTooLargeError extends Error {}
export class AttachmentUploadMissingError extends Error {}

/**
 * Confirms an upload actually landed in S3, enforces the size limit after
 * the fact (a presigned PUT cannot cap size up front), and computes the
 * attachment's sha256 by reading the object back — never from a
 * client-supplied value, for the same provenance reason the ledger's own
 * event hashes are always server-computed.
 */
export async function confirmAttachmentUpload(
  caseId: string,
  attachmentId: string,
  s3Key: string,
  mimeType: string,
  uploadedBy: string,
): Promise<AttachmentRecord> {
  const head = await s3Client.send(new HeadObjectCommand({ Bucket: UPLOAD_BUCKET, Key: s3Key })).catch(() => undefined);
  if (!head) throw new AttachmentUploadMissingError(`no object found at ${s3Key}; upload did not complete`);
  if ((head.ContentLength ?? 0) > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentTooLargeError(`attachment is ${head.ContentLength} bytes, exceeding the ${MAX_ATTACHMENT_BYTES} byte limit`);
  }

  // sha256 is computed server-side by actually reading the object's bytes
  // back from S3 — never from a client-supplied value, and never from the
  // ETag (which is MD5-based, and for multipart uploads is not even a
  // digest of the full object content at all). This is what makes AC-07
  // ("Photo file replaced in S3 -> Object Lock blocks it; /verify flags any
  // hash mismatch") a meaningful check rather than a placeholder one.
  const getResult = await s3Client.send(new GetObjectCommand({ Bucket: UPLOAD_BUCKET, Key: s3Key }));
  const hash = createHash('sha256');
  const body = getResult.Body;
  if (!body || !('transformToByteArray' in body)) {
    throw new AttachmentUploadMissingError(`could not read object body at ${s3Key}`);
  }
  hash.update(await body.transformToByteArray());
  const sha256 = hash.digest('hex');

  const record: AttachmentRecord = {
    PK: attachmentPk(caseId),
    SK: attachmentSk(attachmentId),
    entity_type: 'ATTACHMENT',
    attachment_id: attachmentId,
    case_id: caseId,
    s3_key: s3Key,
    sha256,
    mime: mimeType,
    size: head.ContentLength ?? 0,
    uploaded_by: uploadedBy,
    created_at: new Date().toISOString(),
  };
  await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: record }));
  return record;
}

export async function recordAiCheck(caseId: string, attachmentId: string, aiCheck: Readonly<Record<string, unknown>>): Promise<void> {
  const existing = await ddb.send(new QueryCommand({
    TableName: TABLE_NAME,
    KeyConditionExpression: 'PK = :pk AND SK = :sk',
    ExpressionAttributeValues: { ':pk': attachmentPk(caseId), ':sk': attachmentSk(attachmentId) },
  }));
  const item = existing.Items?.[0] as AttachmentRecord | undefined;
  if (!item) return;
  await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: { ...item, ai_check: aiCheck } }));
}

export async function listAttachmentsForCase(caseId: string): Promise<AttachmentRecord[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': attachmentPk(caseId), ':prefix': 'ATTACHMENT#' },
    }),
  );
  return (result.Items as AttachmentRecord[] | undefined) ?? [];
}
