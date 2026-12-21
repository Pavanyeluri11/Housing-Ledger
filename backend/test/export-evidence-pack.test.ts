import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const { GetCommand, QueryCommand, PutCommand, TransactWriteCommand } = await import('@aws-sdk/lib-dynamodb');
const { sealEvent, GENESIS_HASH } = await import('../src/ledger/hash-chain.js');
const { handler } = await import('../src/handlers/export-evidence-pack.js');

beforeEach(() => {
  ddbMock.reset();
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

describe('GET /cases/{caseId}/evidence-pack — AC-13', () => {
  it('AC-13: the manifest hashes exactly match the stored ledger event hashes', async () => {
    const e0 = sealEvent({ case_id: 'case-1', seq: 0, event_type: 'submitted', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T09:00:00.000Z', payload: { hazard_type: 'damp_mould' } }, GENESIS_HASH);
    const e1 = sealEvent({ case_id: 'case-1', seq: 1, event_type: 'comment_added', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T10:00:00.000Z', payload: {} }, e0.hash);
    const records = [
      { PK: 'CASE#case-1', SK: 'EVENT#000000000000', entity_type: 'CASE_EVENT', ...e0 },
      { PK: 'CASE#case-1', SK: 'EVENT#000000000001', entity_type: 'CASE_EVENT', ...e1 },
    ];

    ddbMock.on(GetCommand).resolves({ Item: caseRecord });
    ddbMock.on(QueryCommand).resolvesOnce({ Items: records }).resolvesOnce({ Items: [] });
    ddbMock.on(PutCommand).resolves({});
    ddbMock.on(TransactWriteCommand).resolves({});

    const response = await handler(eventFor('tenant-1', 'case-1'));

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body!);
    expect(body.manifest.chainValid).toBe(true);
    expect(body.manifest.events).toEqual([
      { seq: 0, eventType: 'submitted', at: '2026-11-13T09:00:00.000Z', hash: e0.hash },
      { seq: 1, eventType: 'comment_added', at: '2026-11-13T10:00:00.000Z', hash: e1.hash },
    ]);
    // The manifest's hashes are IDENTICAL to what is actually stored —
    // not recomputed/reformatted differently — which is exactly what a
    // reader of the export pack needs to be able to independently verify.
    expect(body.manifest.events[0].hash).toBe(records[0]!.hash);
    expect(body.manifest.events[1].hash).toBe(records[1]!.hash);
  });

  it('includes attachment sha256 values verbatim in the manifest', async () => {
    const e0 = sealEvent({ case_id: 'case-1', seq: 0, event_type: 'submitted', actor_id: 'tenant-1', actor_role: 'tenant', at: '2026-11-13T09:00:00.000Z', payload: {} }, GENESIS_HASH);
    ddbMock.on(GetCommand).resolves({ Item: caseRecord });
    ddbMock.on(QueryCommand)
      .resolvesOnce({ Items: [{ PK: 'CASE#case-1', SK: 'EVENT#000000000000', entity_type: 'CASE_EVENT', ...e0 }] })
      .resolvesOnce({ Items: [{ attachment_id: 'att-1', sha256: 'deadbeef'.repeat(8), mime: 'image/jpeg', size: 1234 }] });
    ddbMock.on(PutCommand).resolves({});
    ddbMock.on(TransactWriteCommand).resolves({});

    const response = await handler(eventFor('tenant-1', 'case-1'));

    const body = JSON.parse(response.body!);
    expect(body.manifest.attachments).toEqual([{ attachmentId: 'att-1', sha256: 'deadbeef'.repeat(8), mime: 'image/jpeg', size: 1234 }]);
  });

  it('a failed audit-trail write does not prevent the export from being returned', async () => {
    const e0 = sealEvent({ case_id: 'case-1', seq: 0, event_type: 'submitted', actor_id: 'tenant-1', actor_role: 'tenant', at: 'x', payload: {} }, GENESIS_HASH);
    ddbMock.on(GetCommand).resolves({ Item: caseRecord });
    ddbMock.on(QueryCommand).resolvesOnce({ Items: [{ PK: 'p', SK: 's', entity_type: 'CASE_EVENT', ...e0 }] }).resolvesOnce({ Items: [] });
    ddbMock.on(TransactWriteCommand).rejects(new Error('simulated write failure'));

    const response = await handler(eventFor('tenant-1', 'case-1'));

    expect(response.statusCode).toBe(200); // export succeeds even though the audit note failed to write
  });
});
