/**
 * Uploads one file to a case: presign, PUT straight to S3, then confirm.
 *
 * The upload bucket uses Object Lock, so S3 only accepts an upload that
 * carries a checksum. We work out the file's SHA-256 here and send it with
 * the presign request; the returned URL is signed for that exact file.
 */
import { api } from './api';

export interface UploadedAttachment {
  readonly attachmentId: string;
  readonly s3Key: string;
}

async function sha256Base64(file: Blob): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  let binary = '';
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function uploadCaseFile(caseId: string, file: File, mimeType: string): Promise<UploadedAttachment> {
  const checksumSha256 = await sha256Base64(file);
  const presign = await api.post<{ attachmentId: string; s3Key: string; uploadUrl: string; uploadHeaders: Record<string, string> }>(
    `/cases/${caseId}/attachments/presign`,
    { mimeType, checksumSha256 },
  );
  const put = await fetch(presign.uploadUrl, { method: 'PUT', body: file, headers: presign.uploadHeaders });
  if (!put.ok) throw new Error(`upload failed with HTTP ${put.status}`);
  await api.post(`/cases/${caseId}/attachments/confirm`, { attachmentId: presign.attachmentId, s3Key: presign.s3Key, mimeType });
  return { attachmentId: presign.attachmentId, s3Key: presign.s3Key };
}
