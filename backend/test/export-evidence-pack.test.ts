import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

const { ddb } = await import('../src/db/client.js');
const { s3Client } = await import('../src/db/s3-client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const s3Mock = mockClient(s3Client as unknown as S3Client);
const { GetCommand, QueryCommand, PutCommand, TransactWriteCommand } = await import('@aws-sdk/lib-dynamodb');
const { GetObjectCommand, PutObjectCommand, ListObjectsV2Command } = await import('@aws-sdk/client-s3');
const { sealEvent, GENESIS_HASH } = await import('../src/ledger/hash-chain.js');
const { handler } = await import('../src/handlers/export-evidence-pack.js');
// @ts-expect-error: plain JS module shared with the browser page.
const { readZip, verifyPack } = await import('../../verifier/verifier-core.mjs');
const { createHash } = await import('node:crypto');

beforeEach(() => {
  ddbMock.reset();
  s3Mock.reset();
  s3Mock.on(PutObjectCommand).resolves({});
  s3Mock.on(ListObjectsV2Command).resolves({ Contents: [] });
});

function eventFor(userId: string, caseId: string): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    pathParameters: { caseId },
    requestContext: { authorizer: { jwt: { claims: { sub: userId, email: `${userId}@example.com` }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const caseRecord = {
  PK: 'USER#tenant-1', SK: 'CASE#case-1', entity_type: 'CASE', case_id: 'case-1', owner_user_id: 'tenant-1',
  mode: 'unlinked', hazard_type: 'damp_mould', state: 'reported', awareness_at: '2026-11-13T09:00:00.000Z', rule_set_version: 'v1',
  reported_by_user_id: 'tenant-1', created_at: 'x', updated_at: 'x',
};

function uploadedZip(): Uint8Array {
  const put = s3Mock.commandCalls(PutObjectCommand)[0]!;
  return put.args[0].input.Body as Uint8Array;
}

describe('GET /cases/{caseId}/evidence-pack (HL-008 v2)', () => {
  it('AC-13: writes the ZIP, returns a short-lived download link, and the manifest matches the stored hashes', async () => {
    const e0 = sealEvent({ case_id: 'case-1', seq: 0, event_type: 'submitted', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T09:00:00.000Z', payload: { hazard_type: 'damp_mould' } }, GENESIS_HASH);
    const e1 = sealEvent({ case_id: 'case-1', seq: 1, event_type: 'comment_added', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T10:00:00.000Z', payload: {} }, e0.hash);
    const records = [
      { PK: 'CASE#case-1', SK: 'EVENT#000000000000', entity_type: 'CASE_EVENT', ...e0 },
      { PK: 'CASE#case-1', SK: 'EVENT#000000000001', entity_type: 'CASE_EVENT', ...e1 },
    ];

    ddbMock.on(GetCommand).resolves({ Item: caseRecord });
    ddbMock.on(QueryCommand).resolvesOnce({ Items: records }).resolvesOnce({ Items: [] }).resolvesOnce({ Items: [records[1]] }); // events, attachments, chain tail
    ddbMock.on(PutCommand).resolves({});
    ddbMock.on(TransactWriteCommand).resolves({});

    const response = await handler(eventFor('tenant-1', 'case-1'));

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body!);
    expect(body.chainValid).toBe(true);
    expect(body.downloadUrl).toMatch(/^https:\/\/.*evidence-packs%2Fcase-1%2F|^https:\/\/.*evidence-packs\/case-1\//);
    expect(body.downloadUrl).toMatch(/X-Amz-Expires=300/);
    expect(body.fileName).toBe('housingledger-HL-CASE-1-evidence-pack.zip');

    const put = s3Mock.commandCalls(PutObjectCommand)[0]!.args[0].input;
    expect(put.Bucket).toBe('test-bucket');
    expect(put.Key).toMatch(/^evidence-packs\/case-1\/.*\.zip$/);
    const zip = uploadedZip();
    expect(body.packSha256).toBe(createHash('sha256').update(zip).digest('hex'));

    const files: Map<string, Uint8Array> = await readZip(zip);
    const ledger = JSON.parse(new TextDecoder().decode(files.get('technical-proof/ledger.json')));
    // Stored hashes verbatim: what a reader of the pack checks against.
    expect(ledger.events.map((e: { hash: string }) => e.hash)).toEqual([records[0]!.hash, records[1]!.hash]);
    const report = await verifyPack(files);
    expect(report.ok).toBe(true);
    // Unlinked case: no org, so no anchors, and the pack says why.
    expect(report.warnings.join(' ')).toMatch(/not held under a landlord organisation/);

    // The audit event carries the pack hash and goes through appendCaseEvent.
    const tx = ddbMock.commandCalls(TransactWriteCommand)[0]!.args[0].input;
    const written = tx.TransactItems![0]!.Put!.Item as { event_type: string; payload: Record<string, unknown> };
    expect(written.event_type).toBe('evidence_pack_exported');
    expect(written.payload['packSha256']).toBe(body.packSha256);
    expect(written.payload['packFormat']).toBe('housingledger-evidence-pack-v2');
    expect(body.auditRecorded).toBe(true);
  });

  it('includes each photo as uploaded, checked against the ledger', async () => {
    const photo = new Uint8Array([1, 2, 3, 4, 5]);
    const photoSha = createHash('sha256').update(photo).digest('hex');
    const e0 = sealEvent({ case_id: 'case-1', seq: 0, event_type: 'submitted', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T09:00:00.000Z', payload: {} }, GENESIS_HASH);
    const e1 = sealEvent({ case_id: 'case-1', seq: 1, event_type: 'attachment_added', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T09:01:00.000Z', payload: { attachmentId: 'att-1', sha256: photoSha, mime: 'image/jpeg', size: 5 } }, e0.hash);
    ddbMock.on(GetCommand).resolves({ Item: caseRecord });
    ddbMock.on(QueryCommand)
      .resolvesOnce({ Items: [{ PK: 'CASE#case-1', SK: 'EVENT#0', entity_type: 'CASE_EVENT', ...e0 }, { PK: 'CASE#case-1', SK: 'EVENT#1', entity_type: 'CASE_EVENT', ...e1 }] })
      .resolvesOnce({ Items: [{ attachment_id: 'att-1', sha256: photoSha, mime: 'image/jpeg', size: 5, s3_key: 'attachments/case-1/att-1.jpg' }] });
    s3Mock.on(GetObjectCommand, { Key: 'attachments/case-1/att-1.jpg' }).resolves({ Body: { transformToByteArray: async () => photo } } as never);
    ddbMock.on(TransactWriteCommand).resolves({});

    const response = await handler(eventFor('tenant-1', 'case-1'));

    const body = JSON.parse(response.body!);
    expect(body.manifest.files.find((f: { role: string }) => f.role === 'attachment')).toMatchObject({ path: 'photos-and-documents/2026-11-13 photo 1.jpg', attachmentId: 'att-1', sha256: photoSha });
    const files: Map<string, Uint8Array> = await readZip(uploadedZip());
    expect(files.get('photos-and-documents/2026-11-13 photo 1.jpg')).toEqual(photo);
    expect((await verifyPack(files)).ok).toBe(true);
  });

  it('a failed audit-trail write does not prevent the export from being returned', async () => {
    const e0 = sealEvent({ case_id: 'case-1', seq: 0, event_type: 'submitted', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T09:00:00.000Z', payload: {} }, GENESIS_HASH);
    ddbMock.on(GetCommand).resolves({ Item: caseRecord });
    ddbMock.on(QueryCommand).resolvesOnce({ Items: [{ PK: 'p', SK: 's', entity_type: 'CASE_EVENT', ...e0 }] }).resolvesOnce({ Items: [] });
    ddbMock.on(TransactWriteCommand).rejects(new Error('simulated write failure'));

    const response = await handler(eventFor('tenant-1', 'case-1'));

    expect(response.statusCode).toBe(200); // export succeeds even though the audit note failed to write
    expect(JSON.parse(response.body!).auditRecorded).toBe(false);
  });
});
