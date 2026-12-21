/**
 * Resolves a list of user ids to their email addresses — org-store's
 * membership records carry only user_id, so notification code needs this
 * separate lookup rather than assuming the membership record itself has
 * an email field (it deliberately doesn't; email lives on the USER record).
 */
import { BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE_NAME } from '../db/client.js';
import { userPk, userSk } from '../db/keys.js';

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
