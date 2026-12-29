/**
 * scripts/backfill-org-index.ts: adds the GSI2 ORGLIST entry to old org
 * META records (DECISIONS.md D20). Mocked; never touches AWS.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand, UpdateCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';

const { backfillOrgIndex } = await import('../../scripts/backfill-org-index.js');

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const mock = mockClient(client);

const oldOrg = (id: string) => ({ PK: `ORG#${id}`, SK: 'ORG#META', entity_type: 'ORG', org_id: id, name: `Org ${id}`, created_at: '2026-11-01T00:00:00.000Z' });
const newOrg = (id: string) => ({ ...oldOrg(id), GSI2PK: 'ORGLIST', GSI2SK: `ORG#${id}` });

beforeEach(() => {
  mock.reset();
  mock.on(ScanCommand).callsFake(async (input: { ExclusiveStartKey?: unknown }) =>
    input.ExclusiveStartKey ? { Items: [newOrg('org-c')] } : { Items: [oldOrg('org-a'), oldOrg('org-b')], LastEvaluatedKey: { PK: 'x' } },
  );
});

describe('backfillOrgIndex', () => {
  it('--dry-run reports what it would add and writes nothing', async () => {
    const lines: string[] = [];
    const result = await backfillOrgIndex(client, 'tbl', true, (l) => lines.push(l));
    expect(result).toEqual({ found: 3, alreadyIndexed: 1, added: ['org-a', 'org-b'], skipped: [] });
    expect(mock.commandCalls(PutCommand)).toHaveLength(0);
    expect(lines.join('\n')).toContain('would add org-a');
    expect(lines.at(-1)).toContain('DRY RUN');
  });

  it('writes the whole record back with the GSI2 keys, conditional on it existing without GSI2PK', async () => {
    mock.on(PutCommand).resolves({});
    const result = await backfillOrgIndex(client, 'tbl', false, () => {});
    expect(result.added).toEqual(['org-a', 'org-b']);
    const puts = mock.commandCalls(PutCommand).map((c) => c.args[0].input);
    expect(puts).toHaveLength(2);
    expect(puts[0]!.Item).toEqual({ ...oldOrg('org-a'), GSI2PK: 'ORGLIST', GSI2SK: 'ORG#org-a' });
    expect(puts[0]!.ConditionExpression).toBe('attribute_exists(PK) AND attribute_not_exists(GSI2PK)');
    expect(mock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(mock.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('is idempotent: a record changed since the read is skipped, not overwritten', async () => {
    mock.on(PutCommand).rejects(new ConditionalCheckFailedException({ message: 'conditional failed', $metadata: {} }));
    const result = await backfillOrgIndex(client, 'tbl', false, () => {});
    expect(result.added).toEqual([]);
    expect(result.skipped).toEqual(['org-a', 'org-b']);
  });
});
