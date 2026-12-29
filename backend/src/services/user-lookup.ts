/**
 * Resolves user ids to email addresses. Membership records carry only
 * user_id; the email lives on the USER record.
 *
 * The USER record often has NO email: the web app sends Cognito ACCESS
 * tokens, which never carry an email claim, so ensureUserRecord() at
 * invite redemption stores the record without one. resolveTenantEmail()
 * therefore falls back to the tenant Cognito pool (looked up by `sub`) and
 * backfills the USER record so later lookups don't need Cognito.
 */
import { BatchGetCommand, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { CognitoIdentityProviderClient, ListUsersCommand } from '@aws-sdk/client-cognito-identity-provider';
import { ddb, TABLE_NAME } from '../db/client.js';
import { userPk, userSk } from '../db/keys.js';

const cognito = new CognitoIdentityProviderClient({ maxAttempts: 2 });

export async function resolveEmails(userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const result = await ddb.send(
    new BatchGetCommand({
      RequestItems: {
        [TABLE_NAME]: { Keys: userIds.map((id) => ({ PK: userPk(id), SK: userSk() })) },
      },
    }),
  );
  const items = (result.Responses?.[TABLE_NAME] as Array<{ email: string }> | undefined) ?? [];
  return items.map((i) => i.email).filter(Boolean);
}

/** Cognito `sub` values are UUIDs; anything else is refused so it can't be smuggled into the ListUsers filter. */
const SUB_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The verified email for a user in the given Cognito pool, or undefined. */
export async function lookupCognitoEmail(
  userPoolId: string,
  sub: string,
  client: CognitoIdentityProviderClient = cognito,
): Promise<string | undefined> {
  if (!SUB_PATTERN.test(sub)) return undefined;
  const result = await client.send(
    new ListUsersCommand({ UserPoolId: userPoolId, Filter: `sub = "${sub}"`, Limit: 1, AttributesToGet: ['email'] }),
  );
  const email = result.Users?.[0]?.Attributes?.find((a) => a.Name === 'email')?.Value;
  return email || undefined;
}

export type PoolEnv = 'TENANT_POOL_ID' | 'LANDLORD_POOL_ID';

/**
 * A user's email: USER record first, then the Cognito pool named by
 * `poolEnv` (tenants: TENANT_POOL_ID, staff: LANDLORD_POOL_ID), backfilling
 * the USER record when one exists. Never throws; undefined when no address
 * can be found.
 */
export async function resolveUserEmail(
  userId: string,
  poolEnv: PoolEnv,
  client: CognitoIdentityProviderClient = cognito,
): Promise<string | undefined> {
  try {
    const record = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: userPk(userId), SK: userSk() } }));
    const stored = (record.Item as { email?: string } | undefined)?.email;
    if (stored) return stored;

    const poolId = process.env[poolEnv];
    if (!poolId) return undefined;
    const email = await lookupCognitoEmail(poolId, userId, client);
    if (!email) return undefined;

    if (record.Item) {
      // Put, not UpdateCommand: IAM denies UpdateItem on the table. Only
      // fills a missing email, never overwrites one.
      await ddb
        .send(
          new PutCommand({
            TableName: TABLE_NAME,
            Item: { ...record.Item, email },
            ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(email)',
          }),
        )
        .catch((err) => {
          if (!(err instanceof ConditionalCheckFailedException)) console.warn('[email] could not save user email', err);
        });
    }
    return email;
  } catch (err) {
    console.warn('[email] user email lookup failed', err instanceof Error ? err.name : err);
    return undefined;
  }
}

export const resolveTenantEmail = (userId: string, client?: CognitoIdentityProviderClient) =>
  resolveUserEmail(userId, 'TENANT_POOL_ID', client);

/** Staff emails for the given user ids (landlord pool), skipping any that can't be found. */
export async function resolveStaffEmails(userIds: readonly string[]): Promise<string[]> {
  const emails = await Promise.all(userIds.map((id) => resolveUserEmail(id, 'LANDLORD_POOL_ID')));
  return emails.filter((e): e is string => Boolean(e));
}
