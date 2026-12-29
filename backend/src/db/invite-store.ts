/**
 * Invite repository — FR-04: single-use/limited-use codes per property,
 * expiry, revocation. Codes are stored HASHED (sha256), never in plaintext,
 * so a DynamoDB read (or leak) does not hand out valid invite codes.
 */
import { createHash, randomBytes } from 'node:crypto';
import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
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
  /** HL-002 "Link a tenant": the staff-logged case the tenant will see once they redeem. */
  readonly caseId?: string;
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
    ...(input.caseId ? { case_id: input.caseId } : {}),
    created_at: new Date().toISOString(),
  };
  await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: record }));
  return { invite: record, code };
}

export async function revokeInvite(orgId: string, propertyId: string, inviteId: string): Promise<void> {
  // Read-then-Put for the same reason as redeemInvite (UpdateItem is denied).
  const existing = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: invitePk(orgId, propertyId), SK: inviteSk(inviteId) } }));
  if (!existing.Item) throw new InviteNotFoundError('invite not found');
  await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: { ...existing.Item, revoked: true } }));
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

  // Optimistic concurrency with a conditional PutItem, not UpdateItem: every
  // application role is DENIED dynamodb:UpdateItem on this table (ledger
  // immutability, infra/lib/api-construct.ts), so an UpdateCommand here
  // fails with AccessDenied in AWS. Mocked unit tests can't catch that.
  // The condition `uses = :seen` means two tenants racing for the last use
  // can't both win: the loser's write fails and is reported as used up.
  const updated: InviteRecord = { ...invite, uses: invite.uses + 1 };
  try {
    await ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: updated,
        ConditionExpression: 'attribute_exists(PK) AND uses = :seen AND uses < max_uses AND revoked = :false AND expires_at > :now',
        ExpressionAttributeValues: { ':seen': invite.uses, ':false': false, ':now': new Date().toISOString() },
      }),
    );
    return updated;
  } catch (err) {
    // Only a failed condition means expired/revoked/used up. Anything else
    // (e.g. AccessDenied, throttling) is a real error and must not be
    // reported to the tenant as "used its maximum number of times".
    if (!(err instanceof ConditionalCheckFailedException)) throw err;
    // Re-check which specific condition failed for a precise AC-14 message
    // (the condition failing atomically doesn't tell us which clause broke).
    const fresh = await findInviteByCode(code);
    if (!fresh) throw new InviteNotFoundError('invite code not recognised');
    if (fresh.revoked) throw new InviteRevokedError('this invite has been revoked');
    if (new Date(fresh.expires_at).getTime() < Date.now()) throw new InviteExpiredError('this invite has expired');
    throw new InviteExhaustedError('this invite has already been used its maximum number of times');
  }
}

/** All invites for one property (HL-017's properties screen). Includes revoked and used-up ones; the caller decides what to show. */
export async function listInvitesForProperty(orgId: string, propertyId: string): Promise<InviteRecord[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': invitePk(orgId, propertyId), ':prefix': 'INVITE#' },
    }),
  );
  return (result.Items as InviteRecord[] | undefined) ?? [];
}

export async function getInvite(orgId: string, propertyId: string, inviteId: string): Promise<InviteRecord | undefined> {
  const result = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: invitePk(orgId, propertyId), SK: inviteSk(inviteId) } }));
  return result.Item as InviteRecord | undefined;
}
