/**
 * Membership and organisation repository.
 */
import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { randomUUID } from 'node:crypto';
import { ddb, TABLE_NAME } from './client.js';
import { membershipPkByOrg, membershipPkByUser, membershipSkByOrg, membershipSkByUser, orgPk, orgSk, userPk, userSk } from './keys.js';
import type { MembershipRecord, MembershipRole, OrgRecord } from './records.js';

export class OrgAlreadyExistsError extends Error {}

export async function getMembership(
  userId: string,
  orgId: string,
): Promise<{ role: MembershipRole; status: string } | undefined> {
  const result = await ddb.send(
    new GetCommand({ TableName: TABLE_NAME, Key: { PK: membershipPkByUser(userId), SK: membershipSkByUser(orgId) } }),
  );
  const item = result.Item as MembershipRecord | undefined;
  if (!item) return undefined;
  return { role: item.role, status: item.status };
}

export async function listMembershipsForUser(userId: string): Promise<MembershipRecord[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': membershipPkByUser(userId), ':prefix': 'MEMBERSHIP#' },
    }),
  );
  return (result.Items as MembershipRecord[] | undefined) ?? [];
}

export async function listStaffForOrg(orgId: string): Promise<MembershipRecord[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': membershipPkByOrg(orgId), ':prefix': 'MEMBERSHIP#' },
    }),
  );
  return (result.Items as MembershipRecord[] | undefined) ?? [];
}

export interface CreateOrgInput {
  readonly name: string;
  readonly repairsEmail: string;
  readonly emergencyPhone: string;
  readonly rshRegNo?: string;
  readonly adminUserId: string;
}

/**
 * Flow A step 1: "Admin signs up, creates the organisation." Writes the org
 * record and the admin's membership atomically-enough for the MVP (two
 * separate conditional PutCommands rather than a transaction, since a
 * partial failure here just means retrying org creation — there is no
 * ledger event or financial side effect to make atomic yet).
 */
export async function createOrganisation(input: CreateOrgInput): Promise<OrgRecord> {
  const orgId = randomUUID();
  const now = new Date().toISOString();
  const org: OrgRecord = {
    PK: orgPk(orgId),
    SK: orgSk(),
    entity_type: 'ORG',
    org_id: orgId,
    name: input.name,
    repairs_email: input.repairsEmail,
    emergency_phone: input.emergencyPhone,
    ...(input.rshRegNo ? { rsh_reg_no: input.rshRegNo } : {}),
    created_at: now,
  };

  try {
    await ddb.send(
      new PutCommand({ TableName: TABLE_NAME, Item: org, ConditionExpression: 'attribute_not_exists(PK)' }),
    );
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) {
      throw new OrgAlreadyExistsError(`org ${orgId} already exists (UUID collision — extremely unlikely)`);
    }
    throw err;
  }

  await addMembership({ userId: input.adminUserId, orgId, role: 'admin' });
  return org;
}

export interface AddMembershipInput {
  readonly userId: string;
  readonly orgId: string;
  readonly role: MembershipRole;
  readonly propertyId?: string;
}

/** Writes both directions of the membership (by-user and by-org), per db/keys.ts's "write twice, read once" pattern. */
export async function addMembership(input: AddMembershipInput): Promise<void> {
  const now = new Date().toISOString();
  const common = {
    entity_type: 'MEMBERSHIP' as const,
    user_id: input.userId,
    org_id: input.orgId,
    role: input.role,
    status: 'active' as const,
    created_at: now,
    ...(input.propertyId ? { property_id: input.propertyId } : {}),
  };
  const byUser: MembershipRecord = { PK: membershipPkByUser(input.userId), SK: membershipSkByUser(input.orgId), ...common };
  const byOrg: MembershipRecord = { PK: membershipPkByOrg(input.orgId), SK: membershipSkByOrg(input.userId), ...common };
  await Promise.all([
    ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: byUser })),
    ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: byOrg })),
  ]);
}

export async function ensureUserRecord(userId: string, email: string | undefined, persona: 'tenant' | 'landlord'): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: TABLE_NAME,
      // email omitted entirely when absent (e.g. an access-token-only
      // session — see auth/context.ts) rather than stored as "" or
      // undefined, so a later real ID-token-bearing request can still
      // backfill it without a dedicated migration.
      Item: { PK: userPk(userId), SK: userSk(), entity_type: 'USER', user_id: userId, ...(email ? { email } : {}), persona },
      ConditionExpression: 'attribute_not_exists(PK)',
    }),
  ).catch((err) => {
    if (!(err instanceof ConditionalCheckFailedException)) throw err; // idempotent: already exists
  });
}
