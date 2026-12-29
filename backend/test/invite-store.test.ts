import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

process.env['TABLE_NAME'] = 'test-table';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);

const {
  createInvite,
  redeemInvite,
  revokeInvite,
  InviteNotFoundError,
  InviteRevokedError,
  InviteExpiredError,
  InviteExhaustedError,
} = await import('../src/db/invite-store.js');

beforeEach(() => {
  ddbMock.reset();
});

describe('invite-store', () => {
  it('createInvite generates a code whose hash is stored, never the code itself', async () => {
    ddbMock.resolves({});
    const { invite, code } = await createInvite({
      orgId: 'org-1',
      propertyId: 'prop-1',
      maxUses: 1,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(code).toMatch(/^[A-Z2-9]{10}$/); // unambiguous alphabet, no 0/O/1/I/L
    expect(invite.code_hash).not.toBe(code);
    expect(invite.code_hash).toHaveLength(64); // sha256 hex
    expect(invite.uses).toBe(0);
    expect(invite.revoked).toBe(false);
  });

  it('AC-14: redeeming an invite past its max uses is rejected with a clear message', async () => {
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    ddbMock.on(await import('@aws-sdk/lib-dynamodb').then((m) => m.QueryCommand)).resolves({
      Items: [{ PK: 'p', SK: 's', uses: 1, max_uses: 1, revoked: false, expires_at: expiresAt, code_hash: 'x' }],
    });
    await expect(redeemInvite('SOMECODE12')).rejects.toThrow(InviteExhaustedError);
  });

  it('AC-14: redeeming an expired invite is rejected', async () => {
    const expiresAt = new Date(Date.now() - 1000).toISOString();
    ddbMock.on(await import('@aws-sdk/lib-dynamodb').then((m) => m.QueryCommand)).resolves({
      Items: [{ PK: 'p', SK: 's', uses: 0, max_uses: 5, revoked: false, expires_at: expiresAt, code_hash: 'x' }],
    });
    await expect(redeemInvite('SOMECODE12')).rejects.toThrow(InviteExpiredError);
  });

  it('AC-14: redeeming a revoked invite is rejected', async () => {
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    ddbMock.on(await import('@aws-sdk/lib-dynamodb').then((m) => m.QueryCommand)).resolves({
      Items: [{ PK: 'p', SK: 's', uses: 0, max_uses: 5, revoked: true, expires_at: expiresAt, code_hash: 'x' }],
    });
    await expect(redeemInvite('SOMECODE12')).rejects.toThrow(InviteRevokedError);
  });

  it('redeeming an unrecognised code is rejected', async () => {
    ddbMock.on(await import('@aws-sdk/lib-dynamodb').then((m) => m.QueryCommand)).resolves({ Items: [] });
    await expect(redeemInvite('NOPE')).rejects.toThrow(InviteNotFoundError);
  });

  it('redeeming a valid invite increments uses via a conditional PutCommand (UpdateItem is denied by IAM)', async () => {
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const { QueryCommand, PutCommand, UpdateCommand } = await import('@aws-sdk/lib-dynamodb');
    ddbMock.on(QueryCommand).resolves({
      Items: [{ PK: 'p', SK: 's', uses: 0, max_uses: 5, revoked: false, expires_at: expiresAt, code_hash: 'x' }],
    });
    ddbMock.on(PutCommand).resolves({});
    const result = await redeemInvite('SOMECODE12');
    expect(result.uses).toBe(1);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    const puts = ddbMock.commandCalls(PutCommand);
    expect(puts).toHaveLength(1);
    expect(puts[0]!.args[0].input.Item).toMatchObject({ uses: 1 });
    expect(puts[0]!.args[0].input.ConditionExpression).toContain('uses = :seen');
    expect(puts[0]!.args[0].input.ExpressionAttributeValues).toMatchObject({ ':seen': 0 });
  });

  it('a lost race for the last use is reported as exhausted', async () => {
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const { QueryCommand, PutCommand } = await import('@aws-sdk/lib-dynamodb');
    const { ConditionalCheckFailedException } = await import('@aws-sdk/client-dynamodb');
    ddbMock.on(QueryCommand).resolves({
      Items: [{ PK: 'p', SK: 's', uses: 4, max_uses: 5, revoked: false, expires_at: expiresAt, code_hash: 'x' }],
    });
    ddbMock.on(PutCommand).rejects(new ConditionalCheckFailedException({ message: 'failed', $metadata: {} }));
    await expect(redeemInvite('SOMECODE12')).rejects.toThrow(InviteExhaustedError);
  });

  it('a non-condition error (e.g. AccessDenied) is NOT reported as "used up"', async () => {
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const { QueryCommand, PutCommand } = await import('@aws-sdk/lib-dynamodb');
    ddbMock.on(QueryCommand).resolves({
      Items: [{ PK: 'p', SK: 's', uses: 0, max_uses: 5, revoked: false, expires_at: expiresAt, code_hash: 'x' }],
    });
    ddbMock.on(PutCommand).rejects(Object.assign(new Error('denied'), { name: 'AccessDeniedException' }));
    await expect(redeemInvite('SOMECODE12')).rejects.toThrow('denied');
  });

  it('revokeInvite rewrites the item with revoked=true using PutCommand', async () => {
    const { GetCommand, PutCommand } = await import('@aws-sdk/lib-dynamodb');
    ddbMock.on(GetCommand).resolves({ Item: { PK: 'p', SK: 's', revoked: false, uses: 1 } });
    ddbMock.on(PutCommand).resolves({});
    await revokeInvite('org-1', 'prop-1', 'inv-1');
    expect(ddbMock.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({ revoked: true, uses: 1 });
  });
});
