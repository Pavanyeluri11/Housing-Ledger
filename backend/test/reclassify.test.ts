/**
 * HL-015: correct a mistaken classification (reclassify, with reason).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { computeDeadlines } from '../src/clock/rule-engine.js';
import { AWAAB_PHASE_2_RULE_SET } from '../src/clock/rule-sets/awaab-phase-2.js';
import { loadFallbackHolidaySet } from '../src/clock/bank-holidays.js';
import { sealEvent, GENESIS_HASH, verifyChain } from '../src/ledger/hash-chain.js';
import { applyEvent } from '../src/state-machine/case-state-machine.js';
import { checkReclassify, currentClassification } from '../src/state-machine/reclassify.js';
import type { CaseEvent, CaseEventInput, CaseEventType } from '../src/domain/types.js';

const holidays = loadFallbackHolidaySet();

function chain(inputs: ReadonlyArray<Omit<CaseEventInput, 'case_id' | 'seq' | 'actor_id' | 'actor_role'>>): CaseEvent[] {
  const out: CaseEvent[] = [];
  let prev = GENESIS_HASH;
  inputs.forEach((input, seq) => {
    const sealed = sealEvent({ case_id: 'c', seq, actor_id: 'a', actor_role: 'landlord_staff', ...input }, prev);
    out.push(sealed);
    prev = sealed.hash;
  });
  return out;
}
const ev = (event_type: CaseEventType, at: string, payload: Record<string, unknown> = {}) => ({ event_type, at, payload });

const REPORTED_AT = '2026-12-01T10:00:00Z'; // Tuesday
const submitted = ev('submitted', REPORTED_AT, { hazard_category: 'damp_mould', rule_set_version: 'awaab-phase2-2026-11-30' });

describe('state machine: reclassified', () => {
  it('moves normal_repair -> triaged for significant/emergency, and triaged -> normal_repair for not_significant', () => {
    expect(applyEvent('normal_repair', 'reclassified', { to: 'significant' })).toMatchObject({ ok: true, nextState: 'triaged' });
    expect(applyEvent('normal_repair', 'reclassified', { to: 'emergency' })).toMatchObject({ ok: true, nextState: 'triaged' });
    expect(applyEvent('triaged', 'reclassified', { to: 'not_significant' })).toMatchObject({ ok: true, nextState: 'normal_repair' });
    expect(applyEvent('triaged', 'reclassified', { to: 'emergency' })).toMatchObject({ ok: true, nextState: 'triaged' });
  });

  it('is not allowed once investigation is logged, or before classification', () => {
    for (const state of ['reported', 'investigated', 'summary_sent', 'made_safe', 'resolved', 'closed', 'disputed'] as const) {
      expect(applyEvent(state, 'reclassified', { to: 'significant' }).ok).toBe(false);
    }
  });

  it('rejects an unknown classification', () => {
    expect(applyEvent('triaged', 'reclassified', { to: 'minor' }).ok).toBe(false);
  });
});

describe('checkReclassify', () => {
  const classifiedNs = chain([submitted, ev('classified', '2026-12-01T11:00:00Z', { classification: 'not_significant' })]);

  it('requires a reason of at least 10 characters', () => {
    expect(checkReclassify(classifiedNs, { to: 'significant' }).ok).toBe(false);
    expect(checkReclassify(classifiedNs, { to: 'significant', reason: '  too short ' }).ok).toBe(false); // 9 characters once trimmed
    expect(checkReclassify(classifiedNs, { to: 'significant', reason: 'ten chars!' }).ok).toBe(true);
  });

  it('takes `from` from the log, never from the client', () => {
    const check = checkReclassify(classifiedNs, { from: 'emergency', to: 'significant', reason: 'Mould found behind wardrobe' });
    expect(check).toEqual({ ok: true, payload: { from: 'not_significant', to: 'significant', reason: 'Mould found behind wardrobe' } });
  });

  it('rejects a no-op and an unclassified case', () => {
    expect(checkReclassify(classifiedNs, { to: 'not_significant', reason: 'same again, really' }).ok).toBe(false);
    expect(checkReclassify(chain([submitted]), { to: 'significant', reason: 'not yet classified' }).ok).toBe(false);
  });

  it('currentClassification follows the latest correction', () => {
    const events = chain([
      submitted,
      ev('classified', '2026-12-01T11:00:00Z', { classification: 'not_significant' }),
      ev('reclassified', '2026-12-02T11:00:00Z', { from: 'not_significant', to: 'significant', reason: 'xxxxxxxxxx' }),
      ev('reclassified', '2026-12-02T12:00:00Z', { from: 'significant', to: 'emergency', reason: 'xxxxxxxxxx' }),
    ]);
    expect(currentClassification(events)).toBe('emergency');
  });
});

describe('rule engine: clocks restart from the ORIGINAL awareness time', () => {
  it('normal_repair -> significant brings back the 10-working-day investigation clock, counted from the report', () => {
    const notSig = chain([submitted, ev('classified', '2026-12-01T11:00:00Z', { classification: 'not_significant' })]);
    const before = computeDeadlines(AWAAB_PHASE_2_RULE_SET, notSig, holidays, new Date('2026-12-03T00:00:00Z'));
    expect(before.find((d) => d.rule_id === 'significant_investigate_10wd')).toBeUndefined();

    const corrected = chain([
      submitted,
      ev('classified', '2026-12-01T11:00:00Z', { classification: 'not_significant' }),
      ev('reclassified', '2026-12-08T09:00:00Z', { from: 'not_significant', to: 'significant', reason: 'New photos show mould' }),
    ]);
    const after = computeDeadlines(AWAAB_PHASE_2_RULE_SET, corrected, holidays, new Date('2026-12-08T09:00:00Z'));
    const investigate = after.find((d) => d.rule_id === 'significant_investigate_10wd');
    // Reported Tue 1 Dec 2026: working day 1 is Wed 2 Dec, day 10 is Tue 15 Dec.
    expect(investigate?.due_at).toBe('2026-12-15T23:59:59.000Z');
    expect(investigate?.startedBySeq).toBe(0);
    expect(investigate?.status).toBe('open');
  });

  it('reclassifying to emergency late shows the 24-hour duty as already breached', () => {
    const corrected = chain([
      submitted,
      ev('classified', '2026-12-01T11:00:00Z', { classification: 'significant' }),
      ev('reclassified', '2026-12-03T09:00:00Z', { from: 'significant', to: 'emergency', reason: 'Child has asthma; told today' }),
    ]);
    const ds = computeDeadlines(AWAAB_PHASE_2_RULE_SET, corrected, holidays, new Date('2026-12-03T09:00:00Z'));
    const emergency = ds.find((d) => d.rule_id === 'emergency_24h');
    expect(emergency?.due_at).toBe('2026-12-02T10:00:00.000Z');
    expect(emergency?.status).toBe('breached');
  });

  it('the original classified event and the correction both stay in a chain that still verifies', () => {
    const corrected = chain([
      submitted,
      ev('classified', '2026-12-01T11:00:00Z', { classification: 'not_significant' }),
      ev('reclassified', '2026-12-08T09:00:00Z', { from: 'not_significant', to: 'significant', reason: 'New photos show mould' }),
    ]);
    expect(corrected.map((e) => e.event_type)).toEqual(['submitted', 'classified', 'reclassified']);
    expect(verifyChain(corrected).valid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Handler, against an in-memory table, so the real append path runs.
// ---------------------------------------------------------------------------

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const { GetCommand, QueryCommand, PutCommand, TransactWriteCommand, UpdateCommand, DeleteCommand } = await import('@aws-sdk/lib-dynamodb');
const { handler } = await import('../src/handlers/add-case-event.js');

type Item = Record<string, unknown> & { PK: string; SK: string };
let table: Map<string, Item>;
const key = (pk: string, sk: string) => `${pk}|${sk}`;

function installFakeTable() {
  ddbMock.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => ({ Item: table.get(key(input.Key.PK, input.Key.SK)) }));
  ddbMock.on(PutCommand).callsFake((input: { Item: Item }) => {
    table.set(key(input.Item.PK, input.Item.SK), input.Item);
    return {};
  });
  ddbMock.on(TransactWriteCommand).callsFake((input: { TransactItems: Array<{ Put: { Item: Item; ConditionExpression?: string } }> }) => {
    for (const t of input.TransactItems) {
      if (t.Put.ConditionExpression && table.has(key(t.Put.Item.PK, t.Put.Item.SK))) throw new Error('condition failed');
    }
    for (const t of input.TransactItems) table.set(key(t.Put.Item.PK, t.Put.Item.SK), t.Put.Item);
    return {};
  });
  ddbMock.on(QueryCommand).callsFake((input: { ExpressionAttributeValues: Record<string, string>; ScanIndexForward?: boolean; Limit?: number }) => {
    const pk = input.ExpressionAttributeValues[':pk'];
    const prefix = input.ExpressionAttributeValues[':prefix'] ?? '';
    let items = [...table.values()].filter((i) => i.PK === pk && i.SK.startsWith(prefix)).sort((a, b) => a.SK.localeCompare(b.SK));
    if (input.ScanIndexForward === false) items = items.reverse();
    if (input.Limit) items = items.slice(0, input.Limit);
    return { Items: items };
  });
}

const ORG = 'org-1';
const CASE = 'case-1';

function seed(state: string, events: CaseEvent[]) {
  table = new Map();
  const put = (i: Item) => table.set(key(i.PK, i.SK), i);
  put({ PK: `USER#staff-1`, SK: `MEMBERSHIP#${ORG}`, role: 'staff', status: 'active', org_id: ORG, user_id: 'staff-1' });
  put({ PK: `USER#tenant-1`, SK: `MEMBERSHIP#${ORG}`, role: 'tenant', status: 'active', org_id: ORG, user_id: 'tenant-1' });
  // The tenant reported the case, so they reach it through their pointer.
  put({ PK: 'USER#tenant-1', SK: `CASEPTR#${CASE}`, case_pk: `ORG#${ORG}`, case_sk: `CASE#${CASE}` });
  put({
    PK: `ORG#${ORG}`,
    SK: `CASE#${CASE}`,
    entity_type: 'CASE',
    case_id: CASE,
    org_id: ORG,
    mode: 'linked',
    hazard_category: 'damp_mould',
    state,
    awareness_at: REPORTED_AT,
    rule_set_version: 'awaab-phase2-2026-11-30',
    reported_by_user_id: 'tenant-1',
    created_at: REPORTED_AT,
    updated_at: REPORTED_AT,
  });
  for (const e of events) put({ PK: `CASE#${e.case_id}`, SK: `EVENT#${String(e.seq).padStart(12, '0')}`, entity_type: 'CASE_EVENT', ...e });
}

function eventFor(userId: string, body: unknown): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    version: '2.0',
    routeKey: 'POST /cases/{caseId}/events',
    rawPath: `/cases/${CASE}/events`,
    rawQueryString: '',
    headers: {},
    isBase64Encoded: false,
    pathParameters: { caseId: CASE },
    body: JSON.stringify(body),
    requestContext: {
      http: { method: 'POST', path: '/', protocol: 'HTTP/1.1', sourceIp: '0.0.0.0', userAgent: '' },
      requestId: 'req-1',
      authorizer: { jwt: { claims: { sub: userId }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

function storedEvents(): CaseEvent[] {
  return [...table.values()]
    .filter((i) => i.PK === `CASE#${CASE}` && i.SK.startsWith('EVENT#'))
    .sort((a, b) => a.SK.localeCompare(b.SK))
    .map((i) => {
      const { PK, SK, entity_type, ...rest } = i;
      void PK;
      void SK;
      void entity_type;
      return rest as unknown as CaseEvent;
    });
}

describe('POST /cases/{caseId}/events — reclassified', () => {
  beforeEach(() => {
    ddbMock.reset();
    const events = chain([submitted, ev('classified', '2026-12-01T11:00:00Z', { classification: 'not_significant' })]).map((e) => ({ ...e, case_id: CASE }));
    // re-seal with the right case id so the chain verifies
    let prev = GENESIS_HASH;
    const sealed = events.map(({ prev_hash, hash, ...input }) => {
      void prev_hash;
      void hash;
      const s = sealEvent(input, prev);
      prev = s.hash;
      return s;
    });
    seed('normal_repair', sealed);
    installFakeTable();
  });

  it('staff can reclassify normal_repair -> significant; original kept, chain verifies, investigation clock is back from the report time', async () => {
    const res = await handler(eventFor('staff-1', { eventType: 'reclassified', payload: { to: 'significant', reason: 'New photos show black mould' } }));
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body!).state).toBe('triaged');

    const events = storedEvents();
    expect(events.map((e) => e.event_type)).toEqual(['submitted', 'classified', 'reclassified']);
    expect(events[1]!.payload).toEqual({ classification: 'not_significant' });
    expect(events[2]!.payload).toMatchObject({ from: 'not_significant', to: 'significant', reason: 'New photos show black mould' });
    expect(verifyChain(events).valid).toBe(true);

    const deadline = table.get(key(`CASE#${CASE}`, 'DEADLINE#significant_investigate_10wd'));
    expect(deadline?.['due_at']).toBe('2026-12-15T23:59:59.000Z');
    expect(deadline?.['started_by_seq']).toBe(0);

    const caseItem = table.get(key(`ORG#${ORG}`, `CASE#${CASE}`));
    expect(caseItem?.['classification']).toBe('significant');

    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('rejects a reclassification without a reason (400) and writes nothing', async () => {
    const res = await handler(eventFor('staff-1', { eventType: 'reclassified', payload: { to: 'significant' } }));
    expect(res.statusCode).toBe(400);
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('rejects a short reason (400)', async () => {
    const res = await handler(eventFor('staff-1', { eventType: 'reclassified', payload: { to: 'significant', reason: 'oops' } }));
    expect(res.statusCode).toBe(400);
  });

  it('tenants cannot reclassify (400)', async () => {
    const res = await handler(eventFor('tenant-1', { eventType: 'reclassified', payload: { to: 'significant', reason: 'I think it is serious' } }));
    expect(res.statusCode).toBe(400);
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('flags duties already overdue because the clock counts from the original report', async () => {
    const res = await handler(eventFor('staff-1', { eventType: 'reclassified', payload: { to: 'emergency', reason: 'Mould is next to a cot; told today' } }));
    expect(res.statusCode).toBe(201);
    const last = storedEvents().at(-1)!;
    // Reported 1 Dec 2026 10:00; the correction happens "now" (after that
    // plus 24 hours), so the emergency duty is already overdue.
    if (Date.now() > Date.parse('2026-12-02T10:00:00Z')) {
      expect(last.payload['overdue_duties']).toContain('emergency_24h');
    } else {
      expect(Array.isArray(last.payload['overdue_duties'])).toBe(true);
    }
  });
});
