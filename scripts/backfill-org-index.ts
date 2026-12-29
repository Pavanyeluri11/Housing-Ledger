/**
 * One-off, idempotent backfill: adds the "every org" GSI2 entry
 * (GSI2PK = ORGLIST, GSI2SK = ORG#<orgId>) to org META records created
 * before `createOrganisation` started writing it (DECISIONS.md D20).
 *
 * Finds org META records with a Scan (filter SK = ORG#META). That's fine for
 * a one-off run by the owner; the app itself never scans.
 * Then, per org without the entry: write the whole record back with
 * PutCommand (UpdateItem is denied by IAM), conditional on the record
 * existing and still having no GSI2PK, so re-running changes nothing.
 *
 * Usage (from the repo root, with the AWS profile and region set):
 *   npx tsx scripts/backfill-org-index.ts --table <TableName> --dry-run
 *   npx tsx scripts/backfill-org-index.ts --table <TableName>
 */
import { DynamoDBClient, ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { pathToFileURL } from 'node:url';
import { ORG_LIST_GSI2_PK, orgListGsi2Sk, orgSk } from '../backend/src/db/keys.js';

type Item = Record<string, unknown>;

export interface BackfillResult {
  readonly found: number;
  readonly alreadyIndexed: number;
  readonly added: string[];
  readonly skipped: string[];
}

export async function backfillOrgIndex(
  client: Pick<DynamoDBDocumentClient, 'send'>,
  tableName: string,
  dryRun: boolean,
  log: (line: string) => void = console.log,
): Promise<BackfillResult> {
  const orgs: Item[] = [];
  let exclusiveStartKey: Item | undefined;
  do {
    const page = await client.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: 'SK = :sk AND entity_type = :type',
        ExpressionAttributeValues: { ':sk': orgSk(), ':type': 'ORG' },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    orgs.push(...((page.Items as Item[] | undefined) ?? []));
    exclusiveStartKey = page.LastEvaluatedKey as Item | undefined;
  } while (exclusiveStartKey);

  let alreadyIndexed = 0;
  const added: string[] = [];
  const skipped: string[] = [];
  for (const org of orgs) {
    const orgId = String(org['org_id']);
    if (org['GSI2PK'] !== undefined) {
      alreadyIndexed += 1;
      if (org['GSI2PK'] !== ORG_LIST_GSI2_PK) log(`WARN ${orgId}: already has GSI2PK=${String(org['GSI2PK'])}, left alone`);
      continue;
    }
    const next = { ...org, GSI2PK: ORG_LIST_GSI2_PK, GSI2SK: orgListGsi2Sk(orgId) };
    if (dryRun) {
      log(`would add ${orgId} (${String(org['name'] ?? '')}): GSI2PK=${next.GSI2PK} GSI2SK=${next.GSI2SK}`);
      added.push(orgId);
      continue;
    }
    try {
      await client.send(
        new PutCommand({
          TableName: tableName,
          Item: next,
          ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(GSI2PK)',
        }),
      );
      log(`added ${orgId}`);
      added.push(orgId);
    } catch (err) {
      if (!(err instanceof ConditionalCheckFailedException)) throw err;
      log(`skipped ${orgId}: changed since it was read (already indexed or gone)`);
      skipped.push(orgId);
    }
  }

  log(`${dryRun ? 'DRY RUN, nothing written. ' : ''}${orgs.length} org(s) found, ${alreadyIndexed} already indexed, ${added.length} ${dryRun ? 'to add' : 'added'}, ${skipped.length} skipped`);
  return { found: orgs.length, alreadyIndexed, added, skipped };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const tableIdx = args.indexOf('--table');
  const tableName = tableIdx >= 0 ? args[tableIdx + 1] : process.env['TABLE_NAME'];
  if (!tableName) {
    console.error('usage: npx tsx scripts/backfill-org-index.ts --table <TableName> [--dry-run]');
    process.exit(2);
  }
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  await backfillOrgIndex(client, tableName, dryRun);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
