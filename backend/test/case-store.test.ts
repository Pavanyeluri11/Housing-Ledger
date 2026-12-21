import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

process.env['TABLE_NAME'] = 'test-table';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);

const { appendCaseEvent, IllegalTransitionError } = await import('../src/db/case-store.js');
const { GetCommand, QueryCommand, TransactWriteCommand } = await import('@aws-sdk/lib-dynamodb');

beforeEach(() => {
  ddbMock.reset();
});

function caseRecordAt(state: string, orgId = 'org-1') {
  return {
    PK: `ORG#${orgId}`,
    SK: 'CASE#case-1',
    entity_type: 'CASE',
    case_id: 'case-1',
    org_id: orgId,
    mode: 'linked',
    hazard_type: 'damp_mould',
    state,
    awareness_at: '2026-11-13T09:00:00.000Z',
    rule_set_version: 'v1',
    reported_by_user_id: 'tenant-1',
    created_at: '2026-11-13T09:00:00.000Z',
    updated_at: '2026-11-13T09:00:00.000Z',
  };
}

describe('appendCaseEvent — AC-15 integration (DynamoDB layer)', () => {
  it('AC-15: an illegal transition is rejected and NO ledger event is written (no TransactWriteCommand sent at all)', async () => {
    ddbMock.on(GetCommand).resolves({ Item: caseRecordAt('reported') });
    ddbMock.on(QueryCommand).resolves({ Items: [] }); // no prior events
    ddbMock.on(TransactWriteCommand).resolves({});

    await expect(
      appendCaseEvent({
        caseId: 'case-1',
        orgId: 'org-1',
        ownerUserId: undefined,
        eventType: 'tenant_confirmed', // illegal from "reported" (must come from "resolved")
        actorId: 'tenant-1',
        actorRole: 'tenant',
        at: new Date().toISOString(),
        payload: {},
        holidays: { dates: new Set(), source: 'fallback' },
      }),
    ).rejects.toThrow(IllegalTransitionError);

    // The key assertion: storage was NEVER asked to write anything.
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('a legal transition writes exactly one TransactWriteCommand containing both the event Put and the case-state Put', async () => {
    ddbMock.on(GetCommand).resolves({ Item: caseRecordAt('draft') });
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    ddbMock.on(TransactWriteCommand).resolves({});

    const result = await appendCaseEvent({
      caseId: 'case-1',
      orgId: 'org-1',
      ownerUserId: undefined,
      eventType: 'submitted',
      actorId: 'tenant-1',
      actorRole: 'tenant',
      at: new Date().toISOString(),
      payload: { hazard_type: 'damp_mould' },
      holidays: { dates: new Set(), source: 'fallback' },
    });

    expect(result.caseRecord.state).toBe('reported');
    expect(result.event.seq).toBe(0);
    expect(result.event.prev_hash).toBe('0'.repeat(64));

    const calls = ddbMock.commandCalls(TransactWriteCommand);
    expect(calls).toHaveLength(1);
    const items = calls[0]!.args[0].input.TransactItems;
    expect(items).toHaveLength(2);
    expect(items![0]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('retries on a conditional-check race and succeeds on the second attempt', async () => {
    ddbMock.on(GetCommand).resolves({ Item: caseRecordAt('draft') });
    ddbMock.on(QueryCommand).resolves({ Items: [] });

    let callCount = 0;
    ddbMock.on(TransactWriteCommand).callsFake(() => {
      callCount += 1;
      if (callCount === 1) {
        const err = new Error('conditional check failed');
        err.name = 'TransactionCanceledException';
        (err as unknown as { CancellationReasons: Array<{ Code: string }> }).CancellationReasons = [
          { Code: 'ConditionalCheckFailed' },
          { Code: 'None' },
        ];
        throw err;
      }
      return {};
    });

    const result = await appendCaseEvent({
      caseId: 'case-1',
      orgId: 'org-1',
      ownerUserId: undefined,
      eventType: 'submitted',
      actorId: 'tenant-1',
      actorRole: 'tenant',
      at: new Date().toISOString(),
      payload: {},
      holidays: { dates: new Set(), source: 'fallback' },
    });

    expect(result.event.seq).toBe(0);
    expect(callCount).toBe(2);
  });
});
