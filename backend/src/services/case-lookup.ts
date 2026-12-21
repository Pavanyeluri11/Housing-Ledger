/**
 * Looks up a case by caseId alone, without a known org/owner context —
 * needed by system-triggered flows (the scheduler tick, the auto-close
 * sweep) that don't have a caller's JWT to resolve access via. This is
 * intentionally NOT exposed through any API handler: it is for
 * system/internal Lambda-to-Lambda use only, where the caller is already
 * privileged (an EventBridge Scheduler target), not an end user.
 *
 * Linear in the number of DynamoDB GSI1 partitions isn't right either —
 * instead this relies on a lightweight CASE_LOOKUP pointer item written
 * alongside every case's primary item, keyed purely by caseId, so this
 * lookup is a single GetItem regardless of mode.
 */
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE_NAME } from '../db/client.js';
import type { CaseRecord } from '../db/records.js';

const lookupPk = (caseId: string) => `CASELOOKUP#${caseId}`;
const lookupSk = () => 'META';

export async function writeCaseLookupPointer(caseRecord: CaseRecord): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: { PK: lookupPk(caseRecord.case_id), SK: lookupSk(), case_pk: caseRecord.PK, case_sk: caseRecord.SK },
    }),
  );
}

export async function findCaseById(caseId: string): Promise<CaseRecord | undefined> {
  const pointer = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: lookupPk(caseId), SK: lookupSk() } }));
  if (!pointer.Item) return undefined;
  const p = pointer.Item as { case_pk: string; case_sk: string };
  const result = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: p.case_pk, SK: p.case_sk } }));
  return result.Item as CaseRecord | undefined;
}
