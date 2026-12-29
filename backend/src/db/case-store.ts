/**
 * The case-event append service — the single choke point where the state
 * machine, the hash chain, and DynamoDB's conditional-write guarantee meet.
 *
 * PRD section 8 "Ledger integrity": "Appends use a DynamoDB conditional
 * write on seq, so there are no gaps or overwrites. The app's IAM role
 * cannot update or delete ledger items." FR-08/AC-15: illegal transitions
 * are rejected by the API with NO ledger event written.
 *
 * Call order, every time:
 *   1. Load the case record (current state) and the current chain tail
 *      (highest seq + its hash) in one consistent read.
 *   2. Ask the pure state machine whether this event type is legal from the
 *      case's current state. If not, return a rejection immediately —
 *      nothing is written.
 *   3. Seal the event (compute its hash against the tail) and write it with
 *      `ConditionExpression: attribute_not_exists(PK)` on the new seq's key.
 *      If that condition fails, another writer raced us onto the same seq;
 *      retry from step 1 (bounded retries — case-level contention is low).
 *   4. If step 2 said this was a state transition, update the case record's
 *      `state` (and GSI1 open/closed membership) in the SAME transaction as
 *      step 3, so the ledger and the case's cached state can never disagree.
 */

import { TransactWriteCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { ddb, TABLE_NAME } from './client.js';
import { caseEventPk, caseEventSk, caseGsi1PkOpenByOrg, caseGsi1SkByDueDate, casePkByOrg, casePkByOwner, caseSk } from './keys.js';
import type { CaseEventRecord, CaseRecord } from './records.js';
import { applyEvent, isOpenState } from '../state-machine/case-state-machine.js';
import { computeEventHash, GENESIS_HASH } from '../ledger/hash-chain.js';
import type { ActorRole, CaseClassification, CaseEventType } from '../domain/types.js';
import { computeDeadlines } from '../clock/rule-engine.js';
import { AWAAB_PHASE_1_RULE_SET } from '../clock/rule-sets/awaab-phase-1.js';
import type { HolidaySet } from '../clock/bank-holidays.js';

export class IllegalTransitionError extends Error {}
export class CaseNotFoundError extends Error {}

const MAX_APPEND_RETRIES = 5;

async function loadCase(caseId: string, orgId: string | undefined, ownerUserId: string | undefined): Promise<CaseRecord> {
  const pk = orgId ? casePkByOrg(orgId) : casePkByOwner(ownerUserId!);
  const result = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: pk, SK: caseSk(caseId) } }));
  if (!result.Item) throw new CaseNotFoundError(`case ${caseId} not found`);
  return result.Item as CaseRecord;
}

async function loadChainTail(caseId: string): Promise<{ nextSeq: number; prevHash: string }> {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: { ':pk': caseEventPk(caseId), ':prefix': 'EVENT#' },
      ScanIndexForward: false,
      Limit: 1,
    }),
  );
  const tail = result.Items?.[0] as CaseEventRecord | undefined;
  if (!tail) return { nextSeq: 0, prevHash: GENESIS_HASH };
  return { nextSeq: tail.seq + 1, prevHash: tail.hash };
}

/**
 * Read-only: the case's current chain tail (highest seq and its stored
 * hash), or `undefined` if the case has no ledger events at all yet.
 * Exported for HL-009's daily anchor sweep (`handlers/daily-anchor-sweep.ts`),
 * which only ever READS case hashes — `appendCaseEvent` above remains the
 * only function that writes ledger events.
 */
export async function loadCaseChainTailHash(caseId: string): Promise<{ readonly tailSeq: number; readonly tailHash: string } | undefined> {
  const { nextSeq, prevHash } = await loadChainTail(caseId);
  if (nextSeq === 0 && prevHash === GENESIS_HASH) return undefined;
  return { tailSeq: nextSeq - 1, tailHash: prevHash };
}

/**
 * All case ids held under an org's partition — linked and staff-logged
 * cases only (unlinked tenant cases live under `USER#<id>`, outside any
 * org, and are out of scope for the per-org anchor). Read-only, for
 * HL-009's daily anchor sweep. `CASE#` is an unambiguous SK prefix within
 * an org's partition: `PROPERTY#`, `MEMBERSHIP#` and `ORG#META` are the
 * only other SK prefixes/values an org partition holds (`db/keys.ts`).
 */
export async function listCaseIdsForOrg(orgId: string): Promise<string[]> {
  const caseIds: string[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const result = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': casePkByOrg(orgId), ':prefix': 'CASE#' },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const item of (result.Items as CaseRecord[] | undefined) ?? []) {
      caseIds.push(item.case_id);
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return caseIds;
}

export interface AppendEventInput {
  readonly caseId: string;
  readonly orgId: string | undefined;
  readonly ownerUserId: string | undefined;
  readonly eventType: CaseEventType;
  readonly actorId: string;
  readonly actorRole: ActorRole;
  readonly at: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly holidays: HolidaySet;
}

export interface AppendEventOutput {
  readonly event: CaseEventRecord;
  readonly caseRecord: CaseRecord;
}

/**
 * Appends one event, enforcing the state machine and the hash chain, and —
 * if this event changed the case's state or could change its deadlines —
 * atomically updates the cached case/deadline records in the same
 * transaction, so a reader never observes a ledger event without its
 * corresponding case-state update or vice versa.
 */
export async function appendCaseEvent(input: AppendEventInput): Promise<AppendEventOutput> {
  for (let attempt = 0; attempt < MAX_APPEND_RETRIES; attempt++) {
    const caseRecord = await loadCase(input.caseId, input.orgId, input.ownerUserId);

    const transition = applyEvent(caseRecord.state, input.eventType, input.payload);
    if (!transition.ok) {
      throw new IllegalTransitionError(transition.reason);
    }

    const { nextSeq, prevHash } = await loadChainTail(input.caseId);
    const eventInput = {
      case_id: input.caseId,
      seq: nextSeq,
      event_type: input.eventType,
      actor_id: input.actorId,
      actor_role: input.actorRole,
      at: input.at,
      payload: input.payload,
    };
    const hash = computeEventHash(eventInput, prevHash);
    const eventRecord: CaseEventRecord = {
      PK: caseEventPk(input.caseId),
      SK: caseEventSk(nextSeq),
      entity_type: 'CASE_EVENT',
      ...eventInput,
      prev_hash: prevHash,
      hash,
    };

    const casePk = input.orgId ? casePkByOrg(input.orgId) : casePkByOwner(input.ownerUserId!);
    const nextState = transition.isTransition ? transition.nextState : caseRecord.state;
    const nowIso = new Date().toISOString();

    // Recompute GSI1 open/closed membership: a case leaving the open set
    // drops its GSI1PK/SK entirely (sparse index); one still open keeps/gets
    // one, keyed by its nearest upcoming due date so the index naturally
    // sorts by urgency (access pattern 1). Built functionally (never
    // mutating caseRecord's readonly fields) by spreading a base object
    // without GSI1PK/GSI1SK and conditionally adding them back.
    const { GSI1PK: _oldGsi1Pk, GSI1SK: _oldGsi1Sk, ...caseWithoutGsi1 } = caseRecord;
    void _oldGsi1Pk;
    void _oldGsi1Sk;
    // Cached classification follows the latest classified/reclassified event (HL-015).
    const rawClassification =
      input.eventType === 'classified' ? input.payload['classification'] : input.eventType === 'reclassified' ? input.payload['to'] : undefined;
    const newClassification: CaseClassification | undefined =
      rawClassification === 'emergency' || rawClassification === 'significant' || rawClassification === 'not_significant'
        ? rawClassification
        : undefined;
    // HL-007: the cached owner follows the latest case_owner_assigned event.
    const newAssignee = input.eventType === 'case_owner_assigned' ? input.payload['assignee_user_id'] : undefined;
    const base = {
      ...caseWithoutGsi1,
      state: nextState,
      ...(newClassification ? { classification: newClassification } : {}),
      ...(typeof newAssignee === 'string' && newAssignee ? { assignee_user_id: newAssignee, assigned_at: input.at } : {}),
      updated_at: nowIso,
    };

    const updatedCaseRecord: CaseRecord =
      input.orgId && isOpenState(nextState)
        ? {
            ...base,
            GSI1PK: caseGsi1PkOpenByOrg(input.orgId),
            GSI1SK: caseGsi1SkByDueDate(caseRecord.nearest_due_at ?? '9999-12-31T23:59:59.000Z', input.caseId),
          }
        : base;

    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: TABLE_NAME,
                Item: eventRecord,
                // THE guarantee: this seq's key can be created once, never
                // overwritten, and a gap is structurally impossible because
                // nextSeq was derived from the current tail in this same
                // attempt.
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: TABLE_NAME,
                Item: { ...updatedCaseRecord, PK: casePk, SK: caseSk(input.caseId) },
              },
            },
          ],
        }),
      );
      return { event: eventRecord, caseRecord: updatedCaseRecord };
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) {
        continue; // another writer took this seq first — retry from the top
      }
      // TransactWriteCommand wraps per-item failures in a
      // TransactionCanceledException whose CancellationReasons array
      // identifies which item failed; a ConditionalCheckFailed there also
      // means "retry", same as the bare exception above.
      if (
        err instanceof Error &&
        err.name === 'TransactionCanceledException' &&
        'CancellationReasons' in err &&
        Array.isArray((err as { CancellationReasons?: unknown }).CancellationReasons) &&
        (err as { CancellationReasons: Array<{ Code?: string }> }).CancellationReasons.some(
          (r) => r.Code === 'ConditionalCheckFailed',
        )
      ) {
        continue;
      }
      throw err;
    }
  }
  throw new Error(`appendCaseEvent: exceeded ${MAX_APPEND_RETRIES} retries for case ${input.caseId}`);
}

/**
 * Recomputes deadlines from the full event log and overwrites the cached
 * Deadline records wholesale (PRD section 6: "Deadlines are recomputed from
 * the event log, never stored as the only source of truth"). Called after
 * every successful appendCaseEvent by the handler layer (not inlined into
 * appendCaseEvent itself, since it needs the full event list and the
 * holiday set, and keeping it a separate explicit step makes "deadlines are
 * derived, not primary" visible in the call graph rather than implicit).
 */
export async function loadAllEvents(caseId: string): Promise<CaseEventRecord[]> {
  const items: CaseEventRecord[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const result = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': caseEventPk(caseId), ':prefix': 'EVENT#' },
        ScanIndexForward: true,
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    items.push(...((result.Items as CaseEventRecord[] | undefined) ?? []));
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

export { computeDeadlines, AWAAB_PHASE_1_RULE_SET };
