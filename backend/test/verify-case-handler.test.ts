import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

const { ddb } = await import('../src/db/client.js');
const { s3Client } = await import('../src/db/s3-client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const s3Mock = mockClient(s3Client as unknown as S3Client);
const { GetCommand, QueryCommand } = await import('@aws-sdk/lib-dynamodb');
const { GetObjectCommand } = await import('@aws-sdk/client-s3');
const { sealEvent, GENESIS_HASH } = await import('../src/ledger/hash-chain.js');
const { handler } = await import('../src/handlers/verify-case.js');

beforeEach(() => {
  ddbMock.reset();
  s3Mock.reset();
});

function eventFor(userId: string, caseId: string): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    pathParameters: { caseId },
    requestContext: { authorizer: { jwt: { claims: { sub: userId, email: `${userId}@example.com` }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const caseRecord = {
  PK: 'USER#tenant-1', SK: 'CASE#case-1', entity_type: 'CASE', case_id: 'case-1', owner_user_id: 'tenant-1',
  mode: 'unlinked', hazard_type: 'damp_mould', state: 'reported', awareness_at: 'x', rule_set_version: 'v1',
  reported_by_user_id: 'tenant-1', created_at: 'x', updated_at: 'x',
};

function sealedEventRecord(seq: number, prevHash: string) {
  const sealed = sealEvent(
    { case_id: 'case-1', seq, event_type: 'comment_added', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T09:00:00.000Z', payload: {} },
    prevHash,
  );
  return { PK: 'CASE#case-1', SK: `EVENT#${String(seq).padStart(12, '0')}`, entity_type: 'CASE_EVENT', ...sealed };
}

describe('GET /cases/{caseId}/verify', () => {
  it('reports valid for a healthy chain with no attachments', async () => {
    const events = [sealedEventRecord(0, GENESIS_HASH)];
    ddbMock.on(GetCommand).resolvesOnce({ Item: caseRecord });
    ddbMock.on(QueryCommand)
      .resolvesOnce({ Items: events }) // loadAllEvents
      .resolvesOnce({ Items: [] }); // listAttachmentsForCase

    const response = await handler(eventFor('tenant-1', 'case-1'));

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body!);
    expect(body.chain).toEqual({ valid: true });
    expect(body.overallValid).toBe(true);
  });

  it('AC-06: a tampered event is detected and the handler names the broken seq', async () => {
    const good = sealedEventRecord(0, GENESIS_HASH);
    const tampered = { ...sealedEventRecord(1, good.hash), payload: { note: 'TAMPERED' }, hash: 'f'.repeat(64) };
    ddbMock.on(GetCommand).resolvesOnce({ Item: caseRecord });
    ddbMock.on(QueryCommand).resolvesOnce({ Items: [good, tampered] }).resolvesOnce({ Items: [] });

    const response = await handler(eventFor('tenant-1', 'case-1'));

    const body = JSON.parse(response.body!);
    expect(body.chain.valid).toBe(false);
    expect(body.chain.firstBrokenSeq).toBe(1);
    expect(body.overallValid).toBe(false);
  });

  it('AC-07: an attachment whose S3 object was replaced is flagged by a hash mismatch', async () => {
    const events = [sealedEventRecord(0, GENESIS_HASH)];
    const originalBytes = Buffer.from('original photo bytes');
    const storedHash = createHash('sha256').update(originalBytes).digest('hex');
    const attachment = { PK: 'CASE#case-1', SK: 'ATTACHMENT#att-1', attachment_id: 'att-1', s3_key: 'attachments/case-1/att-1.jpg', sha256: storedHash };

    ddbMock.on(GetCommand).resolvesOnce({ Item: caseRecord });
    ddbMock.on(QueryCommand).resolvesOnce({ Items: events }).resolvesOnce({ Items: [attachment] });

    // The object in S3 has been REPLACED with different bytes than what
    // was originally hashed — simulating a tamper/swap attack.
    const replacedBytes = Buffer.from('a completely different, swapped-in photo');
    s3Mock.on(GetObjectCommand).resolves({
      Body: { transformToByteArray: async () => replacedBytes } as never,
    });

    const response = await handler(eventFor('tenant-1', 'case-1'));

    const body = JSON.parse(response.body!);
    expect(body.chain.valid).toBe(true); // the ledger chain itself is fine
    expect(body.attachments).toEqual([{ attachmentId: 'att-1', valid: false }]);
    expect(body.overallValid).toBe(false); // but overall verification still fails
  });

  it('an attachment whose S3 bytes still match its stored hash passes verification', async () => {
    const events = [sealedEventRecord(0, GENESIS_HASH)];
    const bytes = Buffer.from('unmodified photo bytes');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const attachment = { PK: 'CASE#case-1', SK: 'ATTACHMENT#att-1', attachment_id: 'att-1', s3_key: 'x', sha256: hash };

    ddbMock.on(GetCommand).resolvesOnce({ Item: caseRecord });
    ddbMock.on(QueryCommand).resolvesOnce({ Items: events }).resolvesOnce({ Items: [attachment] });
    s3Mock.on(GetObjectCommand).resolves({ Body: { transformToByteArray: async () => bytes } as never });

    const response = await handler(eventFor('tenant-1', 'case-1'));

    const body = JSON.parse(response.body!);
    expect(body.attachments).toEqual([{ attachmentId: 'att-1', valid: true }]);
    expect(body.overallValid).toBe(true);
  });

  it('a missing S3 object (deleted attachment) is reported invalid, not a 500', async () => {
    const events = [sealedEventRecord(0, GENESIS_HASH)];
    const attachment = { PK: 'CASE#case-1', SK: 'ATTACHMENT#att-1', attachment_id: 'att-1', s3_key: 'x', sha256: 'abc' };
    ddbMock.on(GetCommand).resolvesOnce({ Item: caseRecord });
    ddbMock.on(QueryCommand).resolvesOnce({ Items: events }).resolvesOnce({ Items: [attachment] });
    s3Mock.on(GetObjectCommand).rejects(new Error('NoSuchKey'));

    const response = await handler(eventFor('tenant-1', 'case-1'));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!).attachments).toEqual([{ attachmentId: 'att-1', valid: false }]);
  });

  it('returns 404 for a case the caller cannot access', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(QueryCommand).resolves({ Items: [] });

    const response = await handler(eventFor('nobody', 'case-1'));

    expect(response.statusCode).toBe(404);
  });
});
