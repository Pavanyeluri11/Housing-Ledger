/**
 * Membership and organisation repository.
 */
import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { randomUUID } from 'node:crypto';
import { ddb, TABLE_NAME } from './client.js';
import { membershipPkByOrg, membershipPkByUser, membershipSkByOrg, membershipSkByUser, ORG_LIST_GSI2_PK, orgListGsi2Sk, orgPk, orgSk, userPk, userSk } from './keys.js';
import type { MembershipRecord, MembershipRole, OrgRecord } from './records.js';
import { normaliseRole } from '../auth/roles.js';

export class OrgAlreadyExistsError extends Error {}

/**
 * Every org id, read from the sparse GSI2 `ORGLIST` partition (paginated
 * Query, no Scan). Read-only. Orgs created before this index entry existed
 * only appear once `scripts/backfill-org-index.ts` has been run.
 */
export async function listAllOrgIds(): Promise<string[]> {
  const orgIds: string[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const result = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk',
        ExpressionAttributeValues: { ':pk': ORG_LIST_GSI2_PK },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const item of (result.Items as OrgRecord[] | undefined) ?? []) {
      if (item.entity_type === 'ORG' && item.org_id) orgIds.push(item.org_id);
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return orgIds;
}

/**
 * The orgs a daily sweep should process: every listed org plus any ids still
 * passed in the scheduled event (the old `pilotOrgIds` input), de-duplicated.
 * If listing fails, logs it and falls back to the event's ids rather than
 * crashing the sweep.
 */
export async function orgIdsForSweep(sweep: string, eventOrgIds: readonly string[] | undefined): Promise<string[]> {
  let listed: string[] = [];
  try {
    listed = await listAllOrgIds();
  } catch (err) {
    console.error(JSON.stringify({ msg: 'org listing failed; using the event orgIds only', sweep, error: err instanceof Error ? err.message : String(err) }));
  }
  return [...new Set([...listed, ...(eventOrgIds ?? [])])];
}

export async function getMembership(
  userId: string,
  orgId: string,
): Promise<{ role: MembershipRole; status: string } | undefined> {
  const result = await ddb.send(
    new GetCommand({ TableName: TABLE_NAME, Key: { PK: membershipPkByUser(userId), SK: membershipSkByUser(orgId) } }),
  );
  const item = result.Item as MembershipRecord | undefined;
  if (!item) return undefined;
  return { role: normaliseRole(item.role), status: item.status };
}

export async function getOrganisation(orgId: string): Promise<OrgRecord | undefined> {
  const result = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: orgPk(orgId), SK: orgSk() } }));
  return result.Item as OrgRecord | undefined;
}

export async function listMembershipsForUser(userId: string): Promise<MembershipRecord[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': membershipPkByUser(userId), ':prefix': 'MEMBERSHIP#' },
    }),
  );
  return ((result.Items as MembershipRecord[] | undefined) ?? []).map(withNormalisedRole);
}

export async function listStaffForOrg(orgId: string): Promise<MembershipRecord[]> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': membershipPkByOrg(orgId), ':prefix': 'MEMBERSHIP#' },
    }),
  );
  return ((result.Items as MembershipRecord[] | undefined) ?? []).map(withNormalisedRole);
}

/** HL-007: pre-HL-007 rows with no recognised role read as `staff` (DECISIONS.md D16). */
function withNormalisedRole(m: MembershipRecord): MembershipRecord {
  return { ...m, role: normaliseRole(m.role) };
}

export class MembershipNotFoundError extends Error {}

/**
 * HL-007: change a member's role. Read-then-Put on BOTH membership rows
 * (IAM denies UpdateItem). The condition makes a concurrent change fail
 * rather than silently win.
 */
export async function setMembershipRole(orgId: string, userId: string, role: MembershipRole): Promise<MembershipRecord> {
  const keys = [
    { PK: membershipPkByUser(userId), SK: membershipSkByUser(orgId) },
    { PK: membershipPkByOrg(orgId), SK: membershipSkByOrg(userId) },
  ];
  const rows = await Promise.all(keys.map((Key) => ddb.send(new GetCommand({ TableName: TABLE_NAME, Key }))));
  const items = rows.map((r) => r.Item as MembershipRecord | undefined);
  if (items.some((i) => !i)) throw new MembershipNotFoundError(`no membership of ${orgId} for ${userId}`);
  const now = new Date().toISOString();
  const written = await Promise.all(
    items.map(async (item) => {
      const next: MembershipRecord = { ...item!, role, updated_at: now };
      await ddb.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: next,
          ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(updated_at) OR updated_at = :seen)',
          ExpressionAttributeValues: { ':seen': item!.updated_at ?? '' },
        }),
      );
      return next;
    }),
  );
  return written[0]!;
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
    // Sparse "every org" entry, so the daily sweeps find this org without a Scan.
    GSI2PK: ORG_LIST_GSI2_PK,
    GSI2SK: orgListGsi2Sk(orgId),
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
  /** HL-007: the admin who invited this member (user id only). */
  readonly invitedBy?: string;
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
    ...(input.invitedBy ? { invited_by: input.invitedBy } : {}),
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
