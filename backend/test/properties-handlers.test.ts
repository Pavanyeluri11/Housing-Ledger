/**
 * HL-017: list properties (with invites) and revoke an invite.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const { GetCommand, QueryCommand, PutCommand, UpdateCommand, DeleteCommand } = await import('@aws-sdk/lib-dynamodb');
const listProperties = await import('../src/handlers/list-properties.js');
const revokeInviteHandler = await import('../src/handlers/revoke-invite.js');

beforeEach(() => {
  ddbMock.reset();
});

function eventFor(userId: string, path: Record<string, string>): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    version: '2.0',
    routeKey: 'X',
    rawPath: '/',
    rawQueryString: '',
    headers: {},
    isBase64Encoded: false,
    pathParameters: path,
    requestContext: {
      http: { method: 'GET', path: '/', protocol: 'HTTP/1.1', sourceIp: '0.0.0.0', userAgent: '' },
      requestId: 'req-1',
      authorizer: { jwt: { claims: { sub: userId }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const membership = (role: string) => ({ Item: { role, status: 'active' } });

const invite = (id: string, overrides: Record<string, unknown> = {}) => ({
  PK: 'ORG#org-1#PROPERTY#p1',
  SK: `INVITE#${id}`,
  entity_type: 'INVITE',
  invite_id: id,
  code_hash: 'hash',
  org_id: 'org-1',
  property_id: 'p1',
  max_uses: 1,
  uses: 0,
  expires_at: '2099-01-01T00:00:00.000Z',
  revoked: false,
  created_at: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

describe('inviteView', () => {
  const now = new Date('2026-12-25T00:00:00.000Z');
  it('derives status in priority order: revoked, expired, used up, active', () => {
    expect(listProperties.inviteView(invite('a', { revoked: true, uses: 1 }) as never, now).status).toBe('revoked');
    expect(listProperties.inviteView(invite('a', { expires_at: '2026-12-01T00:00:00.000Z' }) as never, now).status).toBe('expired');
    expect(listProperties.inviteView(invite('a', { uses: 1 }) as never, now).status).toBe('used_up');
    const active = listProperties.inviteView(invite('a', { max_uses: 3, uses: 1 }) as never, now);
    expect(active).toMatchObject({ status: 'active', usesLeft: 2 });
  });
});

describe('GET /orgs/{orgId}/properties', () => {
  it('lists properties with their invites and never returns a code or its hash', async () => {
    ddbMock.on(GetCommand).resolves(membership('staff'));
    ddbMock
      .on(QueryCommand)
      .resolvesOnce({
        Items: [
          { property_id: 'p1', org_id: 'org-1', address_lines: ['1 High St'], postcode: 'SW1A 1AA', created_at: '2026-12-01T00:00:00.000Z' },
        ],
      })
      .resolvesOnce({ Items: [invite('i1'), invite('i2', { revoked: true, created_at: '2026-12-02T00:00:00.000Z' })] });
    const res = await listProperties.handler(eventFor('staff-1', { orgId: 'org-1' }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body!);
    expect(body.properties).toHaveLength(1);
    expect(body.properties[0].invites.map((i: { inviteId: string }) => i.inviteId)).toEqual(['i2', 'i1']);
    expect(res.body).not.toContain('hash');
  });

  it('rejects a tenant (400) and a non-member (400)', async () => {
    ddbMock.on(GetCommand).resolvesOnce(membership('tenant')).resolvesOnce({});
    expect((await listProperties.handler(eventFor('t1', { orgId: 'org-1' }))).statusCode).toBe(400);
    expect((await listProperties.handler(eventFor('x', { orgId: 'org-1' }))).statusCode).toBe(400);
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0);
  });
});

describe('POST .../invites/{inviteId}/revoke', () => {
  const path = { orgId: 'org-1', propertyId: 'p1', inviteId: 'i1' };

  it('staff can revoke: the invite is written back with revoked=true via Put (no Update/Delete)', async () => {
    ddbMock.on(GetCommand).resolvesOnce(membership('staff')).resolvesOnce({ Item: invite('i1') });
    ddbMock.on(PutCommand).resolves({});
    const res = await revokeInviteHandler.handler(eventFor('staff-1', path));
    expect(res.statusCode).toBe(200);
    const puts = ddbMock.commandCalls(PutCommand);
    expect(puts).toHaveLength(1);
    expect(puts[0]!.args[0].input.Item).toMatchObject({ invite_id: 'i1', revoked: true });
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('a tenant cannot revoke (400, nothing written)', async () => {
    ddbMock.on(GetCommand).resolves(membership('tenant'));
    const res = await revokeInviteHandler.handler(eventFor('t1', path));
    expect(res.statusCode).toBe(400);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('an unknown invite is 404', async () => {
    ddbMock.on(GetCommand).resolvesOnce(membership('admin')).resolvesOnce({});
    const res = await revokeInviteHandler.handler(eventFor('a1', path));
    expect(res.statusCode).toBe(404);
  });
});
