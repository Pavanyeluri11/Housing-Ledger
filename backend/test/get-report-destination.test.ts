import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const { QueryCommand } = await import('@aws-sdk/lib-dynamodb');
const { handler } = await import('../src/handlers/get-report-destination.js');

beforeEach(() => {
  ddbMock.reset();
});

function eventFor(userId: string): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    version: '2.0',
    routeKey: 'GET /me/report-destination',
    rawPath: '/me/report-destination',
    rawQueryString: '',
    headers: {},
    isBase64Encoded: false,
    requestContext: {
      http: { method: 'GET', path: '/me/report-destination', protocol: 'HTTP/1.1', sourceIp: '0.0.0.0', userAgent: '' },
      requestId: 'req-1',
      authorizer: { jwt: { claims: { sub: userId }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const body = (r: Awaited<ReturnType<typeof handler>>) => JSON.parse(r.body!);

describe('GET /me/report-destination', () => {
  it('returns linked mode from the newest active tenant membership', async () => {
    ddbMock.on(QueryCommand).resolvesOnce({
      Items: [
        { org_id: 'org-old', role: 'tenant', status: 'active', created_at: '2026-01-01T00:00:00Z' },
        { org_id: 'org-new', role: 'tenant', status: 'active', created_at: '2026-06-01T00:00:00Z' },
        { org_id: 'org-gone', role: 'tenant', status: 'revoked', created_at: '2026-09-01T00:00:00Z' },
      ],
    });
    const response = await handler(eventFor('t1'));
    expect(response.statusCode).toBe(200);
    expect(body(response)).toEqual({ mode: 'linked', orgId: 'org-new' });
  });

  it('ignores staff/admin memberships and falls back to the newest unlinked case email', async () => {
    ddbMock
      .on(QueryCommand)
      .resolvesOnce({ Items: [{ org_id: 'org-x', role: 'staff', status: 'active', created_at: '2026-01-01T00:00:00Z' }] })
      .resolvesOnce({
        Items: [
          { mode: 'unlinked', unlinked_repairs_email: 'old@example.com', created_at: '2026-11-01T00:00:00Z' },
          { mode: 'unlinked', unlinked_repairs_email: 'new@example.com', created_at: '2026-11-10T00:00:00Z' },
        ],
      });
    const response = await handler(eventFor('t1'));
    expect(body(response)).toEqual({ mode: 'unlinked', unlinkedRepairsEmail: 'new@example.com' });
  });

  it('returns none when nothing is known', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const response = await handler(eventFor('t1'));
    expect(body(response)).toEqual({ mode: 'none' });
  });

  it('rejects a request with no authorizer context before touching DynamoDB', async () => {
    const e = eventFor('x');
    const response = await handler({ ...e, requestContext: { ...e.requestContext, authorizer: undefined } } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
    expect(response.statusCode).toBe(401);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});
