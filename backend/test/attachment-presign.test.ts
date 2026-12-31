/**
 * The upload bucket uses Object Lock, so S3 refuses a PUT without a checksum
 * header. The presigned URL must sign the browser's SHA-256 (so S3 checks the
 * file against it) and must not carry the SDK's default CRC32 of an empty body.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';

process.env['AWS_REGION'] ??= 'eu-west-2';
process.env['AWS_ACCESS_KEY_ID'] ??= 'test';
process.env['AWS_SECRET_ACCESS_KEY'] ??= 'test';
const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const { presignAttachmentUpload, InvalidChecksumError } = await import('../src/db/attachment-store.js');

const SHA = 'n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=';

describe('presigned photo upload', () => {
  beforeEach(() => {
    ddbMock.reset();
    ddbMock.on(QueryCommand).resolves({ Items: [] });
  });

  it('signs the SHA-256 header and returns the headers the browser must send', async () => {
    const r = await presignAttachmentUpload({ caseId: 'c1', mimeType: 'image/jpeg', checksumSha256: SHA });
    const q = new URL(r.uploadUrl).searchParams;
    expect(q.get('X-Amz-SignedHeaders')).toContain('x-amz-checksum-sha256');
    expect(q.has('x-amz-checksum-crc32')).toBe(false);
    expect(q.has('x-amz-checksum-sha256')).toBe(false);
    expect(r.uploadHeaders).toEqual({ 'Content-Type': 'image/jpeg', 'x-amz-checksum-sha256': SHA });
  });

  it('refuses a missing or malformed checksum', async () => {
    await expect(presignAttachmentUpload({ caseId: 'c1', mimeType: 'image/jpeg', checksumSha256: '' })).rejects.toBeInstanceOf(InvalidChecksumError);
    await expect(presignAttachmentUpload({ caseId: 'c1', mimeType: 'image/jpeg', checksumSha256: 'abc' })).rejects.toBeInstanceOf(InvalidChecksumError);
  });
});
