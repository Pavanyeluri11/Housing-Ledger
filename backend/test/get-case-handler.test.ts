import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const { GetCommand, QueryCommand } = await import('@aws-sdk/lib-dynamodb');
const { handler } = await import('../src/handlers/get-case.js');

beforeEach(() => {
  ddbMock.reset();
});

function eventFor(userId: string, caseId: string): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    version: '2.0',
    routeKey: 'GET /cases/{caseId}',
    rawPath: `/cases/${caseId}`,
    rawQueryString: '',
    headers: {},
    pathParameters: { caseId },
    isBase64Encoded: false,
    requestContext: {
      accountId: '',
      apiId: '',
      domainName: '',
      domainPrefix: '',
      http: { method: 'GET', path: `/cases/${caseId}`, protocol: 'HTTP/1.1', sourceIp: '0.0.0.0', userAgent: '' },
      requestId: 'req-1',
      routeKey: 'GET /cases/{caseId}',
      stage: '$default',
      time: '',
      timeEpoch: 0,
      authorizer: { jwt: { claims: { sub: userId, email: `${userId}@example.com` }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

describe('GET /cases/{caseId} — AC-08 cross-org isolation', () => {
  it('AC-08: a staff user of org A requesting a case belonging to org B gets 404, not 403 or 200', async () => {
    // The requesting user (staff of org A) has no unlinked case with this
    // id, no tenant pointer for it, and their only active membership is
    // org A — which does not contain this case either. Every lookup path
    // misses.
    ddbMock.on(GetCommand).resolves({ Item: undefined }); // unlinked-own, tenant-pointer, and org-A lookups all miss
    ddbMock.on(QueryCommand).resolves({
      Items: [{ user_id: 'staff-org-a', org_id: 'org-A', role: 'staff', status: 'active' }],
    });

    const response = await handler(eventFor('staff-org-a', 'case-belongs-to-org-b'));

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body!)).toMatchObject({ error: 'not_found' });
  });

  it('a staff user of the CORRECT org CAN fetch the case', async () => {
    const caseRecord = {
      PK: 'ORG#org-A', SK: 'CASE#case-1', entity_type: 'CASE', case_id: 'case-1', org_id: 'org-A',
      mode: 'linked', hazard_type: 'damp_mould', state: 'reported', awareness_at: '2026-11-13T09:00:00.000Z',
      rule_set_version: 'v1', reported_by_user_id: 'tenant-1', created_at: 'x', updated_at: 'x',
    };
    // unlinked-own and tenant-pointer checks miss; org-A lookup hits.
    ddbMock
      .on(GetCommand)
      .resolvesOnce({ Item: undefined }) // unlinked-own
      .resolvesOnce({ Item: undefined }) // tenant-pointer
      .resolvesOnce({ Item: caseRecord }) // org-A lookup
      .resolvesOnce({ Item: { role: 'staff', status: 'active' } }); // HL-007: caller's role, for the owner fields
    ddbMock.on(QueryCommand).resolves({
      Items: [{ user_id: 'staff-org-a', org_id: 'org-A', role: 'staff', status: 'active' }],
    });

    const response = await handler(eventFor('staff-org-a', 'case-1'));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!).case.caseId).toBe('case-1');
    expect(JSON.parse(response.body!).case.orgId).toBe('org-A');
    expect(JSON.parse(response.body!).case.viewerRole).toBe('staff');
  });

  it('a tenant CAN fetch their own unlinked case directly', async () => {
    const caseRecord = {
      PK: 'USER#tenant-1', SK: 'CASE#case-2', entity_type: 'CASE', case_id: 'case-2', owner_user_id: 'tenant-1',
      mode: 'unlinked', hazard_type: 'gas_smell', state: 'reported', awareness_at: 'x', rule_set_version: 'v1',
      reported_by_user_id: 'tenant-1', created_at: 'x', updated_at: 'x',
    };
    ddbMock.on(GetCommand).resolvesOnce({ Item: caseRecord });

    const response = await handler(eventFor('tenant-1', 'case-2'));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!).case.mode).toBe('unlinked');
  });

  it('a tenant with NO memberships at all and no matching case gets 404 (no QueryCommand even needed to resolve "not found")', async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    ddbMock.on(QueryCommand).resolves({ Items: [] });

    const response = await handler(eventFor('random-user', 'some-case'));

    expect(response.statusCode).toBe(404);
  });

  it('a request with no JWT authorizer context at all is rejected 401, before any DynamoDB call', async () => {
    const badEvent = {
      ...eventFor('x', 'y'),
      requestContext: { ...eventFor('x', 'y').requestContext, authorizer: undefined },
    } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;

    const response = await handler(badEvent);

    expect(response.statusCode).toBe(401);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});
