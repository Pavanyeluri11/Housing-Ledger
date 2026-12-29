/**
 * The daily sweeps find every org themselves (GSI2 `ORGLIST`), plus any
 * org ids still passed in the EventBridge input (DECISIONS.md D20).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { FakeTable } from './fake-table.js';

const { ddb } = await import('../src/db/client.js');
const { s3Client } = await import('../src/db/s3-base-client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const s3Mock = mockClient(s3Client as unknown as S3Client);
const { QueryCommand } = await import('@aws-sdk/lib-dynamodb');
const { listAllOrgIds, orgIdsForSweep } = await import('../src/db/org-store.js');
const anchorSweep = await import('../src/handlers/daily-anchor-sweep.js');
const autoCloseSweep = await import('../src/handlers/auto-close-sweep.js');
const createOrg = await import('../src/handlers/create-org.js');

const orgItem = (orgId: string) => ({ PK: `ORG#${orgId}`, SK: 'ORG#META', entity_type: 'ORG', org_id: orgId, GSI2PK: 'ORGLIST', GSI2SK: `ORG#${orgId}` });

type QueryInput = { IndexName?: string; ExpressionAttributeValues?: Record<string, unknown>; ExclusiveStartKey?: Record<string, unknown> };

/** Answers the ORGLIST query in two pages; every other query (cases, GSI1 open cases) returns nothing. */
function mockOrgListPages(page1: string[], page2: string[]): void {
  ddbMock.on(QueryCommand).callsFake(async (input: QueryInput) => {
    if (input.IndexName === 'GSI2' && input.ExpressionAttributeValues?.[':pk'] === 'ORGLIST') {
      if (!input.ExclusiveStartKey) return { Items: page1.map(orgItem), LastEvaluatedKey: { PK: 'page-2' } };
      return { Items: page2.map(orgItem) };
    }
    return { Items: [] };
  });
}

function orgListQueries(): QueryInput[] {
  return ddbMock
    .commandCalls(QueryCommand)
    .map((c) => c.args[0].input as QueryInput)
    .filter((i) => i.ExpressionAttributeValues?.[':pk'] === 'ORGLIST');
}

/** Org ids the auto-close sweep queried GSI1 "open by org" for, in order. */
function autoCloseOrgsQueried(): string[] {
  return ddbMock
    .commandCalls(QueryCommand)
    .map((c) => c.args[0].input as QueryInput)
    .filter((i) => i.IndexName === 'GSI1')
    .map((i) => String(i.ExpressionAttributeValues?.[':pk']).replace(/^ORG#/, '').replace(/#OPEN$/, ''));
}

beforeEach(() => {
  ddbMock.reset();
  s3Mock.reset();
  s3Mock.on(PutObjectCommand).resolves({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('listAllOrgIds', () => {
  it('queries GSI2 ORGLIST (never a Scan) and follows every page', async () => {
    mockOrgListPages(['org-a', 'org-b'], ['org-c']);
    expect(await listAllOrgIds()).toEqual(['org-a', 'org-b', 'org-c']);
    const queries = orgListQueries();
    expect(queries).toHaveLength(2);
    expect(queries[0]!.IndexName).toBe('GSI2');
    expect(queries[1]!.ExclusiveStartKey).toEqual({ PK: 'page-2' });
  });
});

describe('orgIdsForSweep', () => {
  it('returns the union of listed and event org ids, without duplicates', async () => {
    mockOrgListPages(['org-a', 'org-b'], ['org-c']);
    expect(await orgIdsForSweep('test', ['org-b', 'org-legacy', 'org-legacy'])).toEqual(['org-a', 'org-b', 'org-c', 'org-legacy']);
  });

  it('works with no event org ids', async () => {
    mockOrgListPages(['org-a'], []);
    expect(await orgIdsForSweep('test', undefined)).toEqual(['org-a']);
  });

  it('if listing fails, logs it and still returns the event org ids', async () => {
    ddbMock.on(QueryCommand).rejects(new Error('AccessDeniedException'));
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await orgIdsForSweep('test', ['org-legacy'])).toEqual(['org-legacy']);
    expect(errorLog).toHaveBeenCalledOnce();
    expect(String(errorLog.mock.calls[0]![0])).toContain('org listing failed');
  });
});

describe('daily anchor sweep', () => {
  it('anchors every listed org plus the event orgs, once each', async () => {
    mockOrgListPages(['org-a', 'org-b'], ['org-c']);
    const result = await anchorSweep.handler({ orgIds: ['org-b', 'org-legacy'] });
    expect(result.anchored.map((a) => a.orgId)).toEqual(['org-a', 'org-b', 'org-c', 'org-legacy']);
    const keys = s3Mock.commandCalls(PutObjectCommand).map((c) => c.args[0].input.Key);
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
  });

  it('still anchors the event orgs when listing fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ddbMock.on(QueryCommand).callsFake(async (input: QueryInput) => {
      if (input.ExpressionAttributeValues?.[':pk'] === 'ORGLIST') throw new Error('AccessDeniedException');
      return { Items: [] };
    });
    const result = await anchorSweep.handler({ orgIds: ['org-legacy'] });
    expect(result.anchored.map((a) => a.orgId)).toEqual(['org-legacy']);
  });

  it('runs with an empty event input', async () => {
    mockOrgListPages(['org-a'], []);
    const result = await anchorSweep.handler({});
    expect(result.anchored.map((a) => a.orgId)).toEqual(['org-a']);
  });
});

describe('auto-close sweep', () => {
  it('checks open cases for every listed org plus the event orgs, once each', async () => {
    mockOrgListPages(['org-a', 'org-b'], ['org-c']);
    await autoCloseSweep.handler({ orgIds: ['org-c', 'org-legacy'] });
    expect(autoCloseOrgsQueried()).toEqual(['org-a', 'org-b', 'org-c', 'org-legacy']);
  });

  it('still checks the event orgs when listing fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ddbMock.on(QueryCommand).callsFake(async (input: QueryInput) => {
      if (input.ExpressionAttributeValues?.[':pk'] === 'ORGLIST') throw new Error('AccessDeniedException');
      return { Items: [] };
    });
    await autoCloseSweep.handler({ orgIds: ['org-legacy'] });
    expect(autoCloseOrgsQueried()).toEqual(['org-legacy']);
  });
});

describe('create-org', () => {
  it('writes the ORGLIST index entry on the org META record, so the sweeps find the new org', async () => {
    const table = new FakeTable();
    table.attach(ddbMock);
    const event = {
      version: '2.0',
      routeKey: 'POST /orgs',
      rawPath: '/orgs',
      rawQueryString: '',
      headers: {},
      isBase64Encoded: false,
      body: JSON.stringify({ name: 'Test Homes', repairsEmail: 'repairs@example.com', emergencyPhone: '0100 000 000' }),
      requestContext: {
        http: { method: 'POST', path: '/orgs', protocol: 'HTTP/1.1', sourceIp: '0.0.0.0', userAgent: '' },
        requestId: 'req-1',
        authorizer: { jwt: { claims: { sub: 'admin-1' }, scopes: [] } },
      },
    } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;

    const res = await createOrg.handler(event);
    expect(res.statusCode).toBe(201);
    const { orgId } = JSON.parse(res.body as string) as { orgId: string };

    const meta = table.get(`ORG#${orgId}`, 'ORG#META');
    expect(meta?.['GSI2PK']).toBe('ORGLIST');
    expect(meta?.['GSI2SK']).toBe(`ORG#${orgId}`);
    expect(await listAllOrgIds()).toEqual([orgId]);
    // Membership rows must not join the org list.
    expect(table.all().filter((i) => i['GSI2PK'] === 'ORGLIST')).toHaveLength(1);
  });
});
