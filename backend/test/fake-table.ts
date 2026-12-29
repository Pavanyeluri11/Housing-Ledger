/**
 * A tiny in-memory stand-in for the single DynamoDB table, wired into
 * aws-sdk-client-mock, so handler tests can run the real code paths end to
 * end (membership check -> case write -> appendCaseEvent -> deadline
 * recompute) without scripting every call by hand.
 *
 * Supports exactly what the app uses: Get, Put (with
 * `attribute_not_exists(PK)`), Query on the table (PK + begins_with SK) and
 * on GSI1/GSI2 (by partition key), BatchGet and TransactWrite of Puts.
 * Update/Delete are NOT supported, on purpose: IAM denies them in AWS, so a
 * test that reaches one fails here too.
 */
import type { AwsStub } from 'aws-sdk-client-mock';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { BatchGetCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';

type Item = Record<string, unknown>;

export class FakeTable {
  readonly items = new Map<string, Item>();

  private static key(pk: unknown, sk: unknown): string {
    return `${String(pk)}\u0000${String(sk)}`;
  }

  put(item: Item, condition?: string): void {
    const k = FakeTable.key(item['PK'], item['SK']);
    if (condition?.includes('attribute_not_exists(PK)') && this.items.has(k)) {
      throw new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });
    }
    this.items.set(k, structuredClone(item));
  }

  get(pk: unknown, sk: unknown): Item | undefined {
    const item = this.items.get(FakeTable.key(pk, sk));
    return item ? structuredClone(item) : undefined;
  }

  all(): Item[] {
    return [...this.items.values()].map((i) => structuredClone(i));
  }

  query(input: { IndexName?: string; ExpressionAttributeValues?: Record<string, unknown>; KeyConditionExpression?: string; ScanIndexForward?: boolean; Limit?: number }): Item[] {
    const values = input.ExpressionAttributeValues ?? {};
    const pk = values[':pk'];
    const prefix = values[':prefix'] as string | undefined;
    const sk = values[':sk'];
    const pkAttr = input.IndexName === 'GSI1' ? 'GSI1PK' : input.IndexName === 'GSI2' ? 'GSI2PK' : 'PK';
    const skAttr = input.IndexName === 'GSI1' ? 'GSI1SK' : input.IndexName === 'GSI2' ? 'GSI2SK' : 'SK';
    let rows = this.all().filter((i) => i[pkAttr] === pk);
    if (prefix !== undefined) rows = rows.filter((i) => String(i[skAttr]).startsWith(prefix));
    if (sk !== undefined) rows = rows.filter((i) => i[skAttr] === sk);
    rows.sort((a, b) => String(a[skAttr]).localeCompare(String(b[skAttr])));
    if (input.ScanIndexForward === false) rows.reverse();
    return input.Limit ? rows.slice(0, input.Limit) : rows;
  }

  /** Wires this table into an aws-sdk-client-mock stub of the document client. */
  attach(mock: AwsStub<object, object, object>): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const m = mock as any;
    m.on(GetCommand).callsFake(async (input: { Key: Item }) => ({ Item: this.get(input.Key['PK'], input.Key['SK']) }));
    m.on(PutCommand).callsFake(async (input: { Item: Item; ConditionExpression?: string }) => {
      this.put(input.Item, input.ConditionExpression);
      return {};
    });
    m.on(QueryCommand).callsFake(async (input: Parameters<FakeTable['query']>[0]) => ({ Items: this.query(input) }));
    m.on(BatchGetCommand).callsFake(async (input: { RequestItems: Record<string, { Keys: Item[] }> }) => {
      const out: Record<string, Item[]> = {};
      for (const [table, req] of Object.entries(input.RequestItems)) {
        out[table] = req.Keys.map((k) => this.get(k['PK'], k['SK'])).filter((i): i is Item => Boolean(i));
      }
      return { Responses: out };
    });
    m.on(TransactWriteCommand).callsFake(async (input: { TransactItems: Array<{ Put?: { Item: Item; ConditionExpression?: string } }> }) => {
      // Check every condition first, then apply: all or nothing.
      for (const t of input.TransactItems) {
        if (!t.Put) throw new Error('FakeTable: only Put is supported in TransactWrite');
        const exists = this.get(t.Put.Item['PK'], t.Put.Item['SK']);
        if (t.Put.ConditionExpression?.includes('attribute_not_exists(PK)') && exists) {
          throw new ConditionalCheckFailedException({ message: 'conditional failed', $metadata: {} });
        }
      }
      for (const t of input.TransactItems) this.put(t.Put!.Item);
      return {};
    });
    m.on(UpdateCommand).rejects(new Error('FakeTable: UpdateItem is denied by IAM for every app role'));
    m.on(DeleteCommand).rejects(new Error('FakeTable: DeleteItem is denied by IAM for every app role'));
  }
}
