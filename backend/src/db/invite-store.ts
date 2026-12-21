/**
 * Invite repository — FR-04: single-use/limited-use codes per property,
 * expiry, revocation. Codes are stored HASHED (sha256), never in plaintext,
 * so a DynamoDB read (or leak) does not hand out valid invite codes.
 */
import { createHash, randomBytes } from 'node:crypto';
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE_NAME } from './client.js';
import { invitePk, inviteSk, inviteGsi2Pk, inviteGsi2Sk } from './keys.js';
import type { InviteRecord } from './records.js';

export class InviteNotFoundError extends Error {}
export class InviteExpiredError extends Error {}
export class InviteRevokedError extends Error {}
export class InviteExhaustedError extends Error {}

function hashCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

/** Generates a human-typeable code (e.g. for a letter) — 10 chars, unambiguous alphabet (no 0/O/1/I/L). */
function generateCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(10);
  let code = '';
  for (let i = 0; i < 10; i++) code += alphabet[bytes[i]! % alphabet.length];
  return code;
}

export interface CreateInviteInput {
  readonly orgId: string;
  readonly propertyId: string;
  readonly maxUses: number;
  readonly expiresAt: string;
}

export async function createInvite(input: CreateInviteInput): Promise<{ invite: InviteRecord; code: string }> {
  const code = generateCode();
  const codeHash = hashCode(code);
  const inviteId = codeHash.slice(0, 16);
  const record: InviteRecord = {
    PK: invitePk(input.orgId, input.propertyId),
    SK: inviteSk(inviteId),
    GSI2PK: inviteGsi2Pk(codeHash),
    GSI2SK: inviteGsi2Sk(),
    entity_type: 'INVITE',
    invite_id: inviteId,
    code_hash: codeHash,
    org_id: input.orgId,
    property_id: input.propertyId,
    max_uses: input.maxUses,
    uses: 0,
    expires_at: input.expiresAt,
    revoked: false,
    created_at: new Date().toISOString(),
  };
  await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: record }));
  return { invite: record, code };
}

export async function revokeInvite(orgId: string, propertyId: string, inviteId: string): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { PK: invitePk(orgId, propertyId), SK: inviteSk(inviteId) },
      UpdateExpression: 'SET revoked = :true',
      ExpressionAttributeValues: { ':true': true },
    }),
  );
}

/** Access pattern 5: "Look up an invite by its code hash" — the GSI2 lookup. */
async function findInviteByCode(code: string): Promise<InviteRecord | undefined> {
  const codeHash = hashCode(code);
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :pk',
      ExpressionAttributeValues: { ':pk': inviteGsi2Pk(codeHash) },
      Limit: 1,
    }),
  );
  return result.Items?.[0] as InviteRecord | undefined;
}

/**
 * Flow B step 1-2 / FR-04: validates and redeems an invite code in one
 * atomic increment, so two tenants racing to redeem the last remaining use
 * of a limited-use code cannot both succeed (AC-14's "rejected with a clear
 * message" for exhausted/expired/revoked codes).
 */
export async function redeemInvite(code: string): Promise<InviteRecord> {
  const invite = await findInviteByCode(code);
  if (!invite) throw new InviteNotFoundError('invite code not recognised');
  if (invite.revoked) throw new InviteRevokedError('this invite has been revoked');
  if (new Date(invite.expires_at).getTime() < Date.now()) throw new InviteExpiredError('this invite has expired');
  if (invite.uses >= invite.max_uses) throw new InviteExhaustedError('this invite has already been used its maximum number of times');

  try {
    const result = await ddb.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { PK: invite.PK, SK: invite.SK },
        UpdateExpression: 'SET uses = uses + :one',
        ConditionExpression: 'uses < max_uses AND revoked = :false AND expires_at > :now',
        ExpressionAttributeValues: { ':one': 1, ':false': false, ':now': new Date().toISOString() },
        ReturnValues: 'ALL_NEW',
      }),
    );
    return result.Attributes as InviteRecord;
  } catch {
    // Re-check which specific condition failed for a precise AC-14 message
    // (the condition failing atomically doesn't tell us which clause broke).
    const fresh = await findInviteByCode(code);
    if (!fresh) throw new InviteNotFoundError('invite code not recognised');
    if (fresh.revoked) throw new InviteRevokedError('this invite has been revoked');
    if (new Date(fresh.expires_at).getTime() < Date.now()) throw new InviteExpiredError('this invite has expired');
    throw new InviteExhaustedError('this invite has already been used its maximum number of times');
  }
}

export async function getInvite(orgId: string, propertyId: string, inviteId: string): Promise<InviteRecord | undefined> {
  const result = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: invitePk(orgId, propertyId), SK: inviteSk(inviteId) } }));
  return result.Item as InviteRecord | undefined;
}
