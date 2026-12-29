import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

process.env['ANCHOR_BUCKET'] = 'test-anchor-bucket';

const { ddb } = await import('../src/db/client.js');
const { s3Client } = await import('../src/db/s3-client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const s3Mock = mockClient(s3Client as unknown as S3Client);
const { QueryCommand } = await import('@aws-sdk/lib-dynamodb');
const { sealEvent, GENESIS_HASH } = await import('../src/ledger/hash-chain.js');
const { handler } = await import('../src/handlers/daily-anchor-sweep.js');
const { buildMerkleRoot } = await import('../src/anchoring/merkle.js');
const { leafHashFor } = await import('../src/anchoring/anchor.js');

// Fixed instant so the anchor's Europe/London calendar date is deterministic.
const NOW = new Date('2026-12-27T06:00:00.000Z');

beforeEach(() => {
  ddbMock.reset();
  s3Mock.reset();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

const ORG = 'org-1';

function caseRecord(caseId: string) {
  return { PK: `ORG#${ORG}`, SK: `CASE#${caseId}`, entity_type: 'CASE', case_id: caseId, org_id: ORG };
}

function eventRecord(caseId: string, seq: number, prevHash: string) {
  const sealed = sealEvent({ case_id: caseId, seq, event_type: 'comment_added', actor_id: 'staff-1', actor_role: 'staff', at: '2026-12-27T08:00:00.000Z', payload: {} }, prevHash);
  return { PK: `CASE#${caseId}`, SK: `EVENT#${String(seq).padStart(12, '0')}`, entity_type: 'CASE_EVENT', ...sealed };
}

describe('daily-anchor-sweep handler', () => {
  it('anchors every case in the org, skips cases with no events, and writes one AnchorDocument to the anchor bucket', async () => {
    const caseAEvent0 = eventRecord('case-a', 0, GENESIS_HASH);
    const caseBEvent0 = eventRecord('case-b', 0, GENESIS_HASH);
    const caseBEvent1 = eventRecord('case-b', 1, caseBEvent0.hash);

    ddbMock.on(QueryCommand).callsFake((input: { ExpressionAttributeValues?: Record<string, string>; ScanIndexForward?: boolean; Limit?: number }) => {
      const pk = input.ExpressionAttributeValues?.[':pk'];
      const prefix = input.ExpressionAttributeValues?.[':prefix'];
      let items: unknown[];
      if (pk === 'ORGLIST') {
        items = []; // org listing (GSI2); this test passes its org in the event
      } else if (pk === `ORG#${ORG}` && prefix === 'CASE#') {
        items = [caseRecord('case-a'), caseRecord('case-b'), caseRecord('case-c')];
      } else if (pk === 'CASE#case-a' && prefix === 'EVENT#') {
        items = [caseAEvent0];
      } else if (pk === 'CASE#case-b' && prefix === 'EVENT#') {
        items = [caseBEvent0, caseBEvent1];
      } else if (pk === 'CASE#case-c' && prefix === 'EVENT#') {
        items = []; // never submitted — nothing to anchor
      } else {
        throw new Error(`unexpected query ${JSON.stringify(input)}`);
      }
      if (input.ScanIndexForward === false) items = [...items].reverse();
      if (input.Limit) items = items.slice(0, input.Limit);
      return { Items: items };
    });
    s3Mock.on(PutObjectCommand).resolves({});

    const result = await handler({ orgIds: [ORG] });

    expect(result.anchored).toHaveLength(1);
    expect(result.anchored[0]!.orgId).toBe(ORG);
    expect(result.anchored[0]!.leafCount).toBe(2); // case-c excluded

    const expectedRoot = buildMerkleRoot([
      leafHashFor({ caseId: 'case-a', tailSeq: 0, tailHash: caseAEvent0.hash }),
      leafHashFor({ caseId: 'case-b', tailSeq: 1, tailHash: caseBEvent1.hash }),
    ]); // caseId ascending order — the fixed leaf order buildAnchorDocument uses
    expect(result.anchored[0]!.merkleRoot).toBe(expectedRoot);

    const puts = s3Mock.commandCalls(PutObjectCommand);
    expect(puts).toHaveLength(1);
    expect(puts[0]!.args[0].input.Bucket).toBe('test-anchor-bucket');
    expect(puts[0]!.args[0].input.Key).toBe(`anchors/${ORG}/2026-12-27.json`);

    const body = JSON.parse(puts[0]!.args[0].input.Body as string);
    expect(body.cases).toEqual([
      { caseId: 'case-a', tailSeq: 0, tailHash: caseAEvent0.hash },
      { caseId: 'case-b', tailSeq: 1, tailHash: caseBEvent1.hash },
    ]);
    expect(body.rfc3161).toBeNull();
  });

  it('an org with zero cases still gets an anchor document (the deterministic empty root)', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    s3Mock.on(PutObjectCommand).resolves({});

    const result = await handler({ orgIds: ['org-empty'] });

    expect(result.anchored).toEqual([{ orgId: 'org-empty', leafCount: 0, merkleRoot: '0'.repeat(64) }]);
  });

  it('writes a separate anchor per org, never touching the ledger table for writes', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    s3Mock.on(PutObjectCommand).resolves({});

    await handler({ orgIds: ['org-1', 'org-2'] });

    expect(s3Mock.commandCalls(PutObjectCommand)).toHaveLength(2);
    // No Put/Update/Delete against DynamoDB anywhere in this handler — it only reads case hashes.
    const { PutCommand, UpdateCommand, DeleteCommand, TransactWriteCommand } = await import('@aws-sdk/lib-dynamodb');
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });
});

describe('cold start without UPLOAD_BUCKET', () => {
  // The anchor Lambda is deliberately not given the upload bucket. vitest
  // sets UPLOAD_BUCKET for every test, so a module-load crash would never
  // show up in a handler test; check the import graph instead.
  it('does not import s3-client.ts, which throws when UPLOAD_BUCKET is unset', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/handlers/daily-anchor-sweep.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/from '\.\.\/db\/s3-client\.js'/);
    expect(src).not.toMatch(/attachment-store/);
  });
});
