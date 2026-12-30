/**
 * HL-002: staff log a hazard report from any channel, with the real
 * awareness time. Covers the roadmap "Done when" list.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { FakeTable } from './fake-table.js';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
// HL-008: the evidence pack is written to S3 and its anchors listed from S3.
const { s3Client } = await import('../src/db/s3-client.js');
const { S3Client, PutObjectCommand, ListObjectsV2Command } = await import('@aws-sdk/client-s3');
const s3Mock = mockClient(s3Client as unknown as InstanceType<typeof S3Client>);
// @ts-expect-error: plain JS module shared with the browser verifier page.
const { readZip } = await import('../../verifier/verifier-core.mjs');
const { UpdateCommand, DeleteCommand } = await import('@aws-sdk/lib-dynamodb');
const staffOpenCase = await import('../src/handlers/staff-open-case.js');
const createInvite = await import('../src/handlers/create-invite.js');
const redeemInvite = await import('../src/handlers/redeem-invite.js');
const listCases = await import('../src/handlers/list-cases.js');
const getCaseEvents = await import('../src/handlers/get-case-events.js');
const { loadAllEvents } = await import('../src/db/case-store.js');
const { verifyChain } = await import('../src/ledger/hash-chain.js');
const { computeDeadlines } = await import('../src/clock/rule-engine.js');
const { AWAAB_PHASE_2_R2_RULE_SET: AWAAB_PHASE_2_RULE_SET } = await import('../src/clock/rule-sets/awaab-phase-2-r2.js');
const { loadFallbackHolidaySet } = await import('../src/clock/bank-holidays.js');
const { checkStaffReport, isLoggedLate } = await import('../src/domain/staff-report.js');
const { applyEvent } = await import('../src/state-machine/case-state-machine.js');
const { awarenessLines, openingMilestone } = await import('../../frontend/src/lib/channel-labels.js');
const exportPack = await import('../src/handlers/export-evidence-pack.js');

const holidays = loadFallbackHolidaySet();
let table: FakeTable;

// Wed 2026-12-16 15:00 London (UTC in winter). A normal working week.
const NOW = new Date('2026-12-16T15:00:00.000Z');

beforeEach(() => {
  ddbMock.reset();
  s3Mock.reset();
  s3Mock.on(PutObjectCommand).resolves({});
  s3Mock.on(ListObjectsV2Command).resolves({ Contents: [] });
  table = new FakeTable();
  table.attach(ddbMock as never);
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  seedOrg('org-a', 'admin-a', 'prop-a');
  seedOrg('org-b', 'admin-b', 'prop-b');
});

afterEach(() => {
  vi.useRealTimers();
});

function seedOrg(orgId: string, adminId: string, propertyId: string): void {
  const membership = { entity_type: 'MEMBERSHIP', user_id: adminId, org_id: orgId, role: 'admin', status: 'active', created_at: 'x' };
  table.put({ PK: `USER#${adminId}`, SK: `MEMBERSHIP#${orgId}`, ...membership });
  table.put({ PK: `ORG#${orgId}`, SK: `MEMBERSHIP#${adminId}`, ...membership });
  table.put({
    PK: `ORG#${orgId}`,
    SK: `PROPERTY#${propertyId}`,
    entity_type: 'PROPERTY',
    property_id: propertyId,
    org_id: orgId,
    address_lines: ['1 High St'],
    postcode: 'SW1A 1AA',
    created_at: '2026-01-01T00:00:00.000Z',
  });
}

function apiEvent(userId: string, opts: { path?: Record<string, string>; body?: unknown; query?: Record<string, string> } = {}) {
  return {
    pathParameters: opts.path ?? {},
    queryStringParameters: opts.query,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    requestContext: { authorizer: { jwt: { claims: { sub: userId }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const phoneReport = (overrides: Record<string, unknown> = {}) => ({
  propertyId: 'prop-a',
  channel: 'phone',
  awarenessAt: '2026-12-16T09:30:00.000Z',
  reportedBy: { role: 'tenant' },
  hazardCategory: 'excess_cold',
  reportedAsEmergency: false,
  description: 'Tenant phoned: boiler not keeping the flat warm.',
  householdFlags: { higherHealthRisk: true },
  ...overrides,
});

async function logReport(body: unknown, userId = 'admin-a', orgId = 'org-a') {
  const res = await staffOpenCase.handler(apiEvent(userId, { path: { orgId }, body }));
  return { res, body: JSON.parse(res.body ?? '{}') };
}

describe('POST /orgs/{orgId}/cases', () => {
  it('an admin logs a phone report; the case is in the queue with deadlines from awarenessAt, not the entry time', async () => {
    const { res, body } = await logReport(phoneReport());
    expect(res.statusCode).toBe(201);
    expect(body.awarenessAt).toBe('2026-12-16T09:30:00.000Z');
    expect(body.enteredAt).toBe(NOW.toISOString());
    expect(body.ruleSetVersion).toBe('awaab-phase2-2026-11-30-r2');

    // 10 working days from Wed 16 Dec 2026, skipping 25 Dec, 28 Dec (substitute day) and 1 Jan: Mon 4 Jan 2027.
    const investigate = body.deadlines.find((d: { ruleId: string }) => d.ruleId === 'significant_investigate_10wd');
    expect(investigate.dueAt).toBe('2027-01-04T23:59:59.000Z');
    const events = await loadAllEvents(body.caseId);
    const expected = computeDeadlines(AWAAB_PHASE_2_RULE_SET, events, holidays, NOW).find((d) => d.rule_id === 'significant_investigate_10wd');
    expect(expected?.startedAt).toBe('2026-12-16T09:30:00.000Z');
    expect(investigate.dueAt).toBe(expected?.due_at);

    const queue = await listCases.handler(apiEvent('admin-a', { query: { orgId: 'org-a' } }));
    const cases = JSON.parse(queue.body!).cases;
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ caseId: body.caseId, mode: 'staff_logged', channel: 'phone', state: 'reported', awarenessAt: '2026-12-16T09:30:00.000Z' });
    expect(cases[0].nearestDueAt).toBeDefined();

    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('the clock counts from awarenessAt: a report logged 3 working days late has deadlines 3 working days earlier', async () => {
    const lateAwareness = '2026-12-11T10:00:00.000Z'; // Fri 11 Dec: 3 working days before Wed 16 Dec
    const { body } = await logReport(phoneReport({ awarenessAt: lateAwareness, awarenessReason: 'Call was logged on paper by the out-of-hours team' }));
    const events = await loadAllEvents(body.caseId);
    const ds = computeDeadlines(AWAAB_PHASE_2_RULE_SET, events, holidays, NOW);
    const triage = ds.find((d) => d.rule_id === 'triage_target_1wd');
    // 1 working day after Fri 11 Dec = Mon 14 Dec, already past: the delay is visible, not hidden.
    expect(triage?.due_at).toBe('2026-12-14T23:59:59.000Z');
    expect(triage?.status).toBe('breached');
  });

  it('awarenessAt 3 working days ago with no reason: 400 and nothing written', async () => {
    const { res, body } = await logReport(phoneReport({ awarenessAt: '2026-12-11T10:00:00.000Z' }));
    expect(res.statusCode).toBe(400);
    expect(body.message).toContain('awarenessReason');
    expect(table.all().filter((i) => i['entity_type'] === 'CASE' || i['entity_type'] === 'CASE_EVENT')).toHaveLength(0);
  });

  it('with a reason it is accepted, and the timeline shows both "first heard about it" and "Recorded in HousingLedger"', async () => {
    const { res, body } = await logReport(
      phoneReport({ awarenessAt: '2026-12-11T10:00:00.000Z', awarenessReason: 'Voicemail only found on Wednesday morning' }),
    );
    expect(res.statusCode).toBe(201);
    const eventsRes = await getCaseEvents.handler(apiEvent('admin-a', { path: { caseId: body.caseId } }));
    const events = JSON.parse(eventsRes.body!).events;
    const opened = events.find((e: { eventType: string }) => e.eventType === 'case_opened');
    expect(opened.payload).toMatchObject({
      channel: 'phone',
      reportedBy: { role: 'tenant' },
      awarenessAt: '2026-12-11T10:00:00.000Z',
      enteredAt: NOW.toISOString(),
      awarenessReason: 'Voicemail only found on Wednesday morning',
      rule_set_version: 'awaab-phase2-2026-11-30-r2',
      logged_late: true,
    });
    const lines = awarenessLines(opened.payload);
    expect(lines[0]).toMatch(/^Landlord first heard about it: Fri,? 11 Dec 2026/);
    expect(lines[1]).toMatch(/^Recorded in HousingLedger: Wed,? 16 Dec 2026/);
  });

  it('awarenessAt in the future: 400', async () => {
    const { res, body } = await logReport(phoneReport({ awarenessAt: '2026-12-16T16:00:00.000Z' }));
    expect(res.statusCode).toBe(400);
    expect(body.message).toContain('future');
    // Even with a reason, the future is never accepted.
    const again = await logReport(phoneReport({ awarenessAt: '2026-12-17T09:00:00.000Z', awarenessReason: 'This should never be allowed' }));
    expect(again.res.statusCode).toBe(400);
  });

  it('awarenessAt before the property was added needs a reason', async () => {
    table.put({
      PK: 'ORG#org-a', SK: 'PROPERTY#prop-new', entity_type: 'PROPERTY', property_id: 'prop-new', org_id: 'org-a',
      address_lines: ['2 High St'], postcode: 'SW1A 1AA', created_at: '2026-12-16T09:00:00.000Z',
    });
    const before = phoneReport({ propertyId: 'prop-new', awarenessAt: '2026-12-16T08:00:00.000Z' });
    expect((await logReport(before)).res.statusCode).toBe(400);
    expect((await logReport({ ...before, awarenessReason: 'Reported before we loaded the property list' })).res.statusCode).toBe(201);
  });

  it('staff of org A cannot open a case on a property of org B: 404, logged, nothing written', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { res } = await logReport(phoneReport({ propertyId: 'prop-b' }));
    expect(res.statusCode).toBe(404);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('staff_open_case_denied'));
    // ...and cannot use org B's path either.
    const viaPath = await logReport(phoneReport({ propertyId: 'prop-b' }), 'admin-a', 'org-b');
    expect(viaPath.res.statusCode).toBe(404);
    expect(table.all().filter((i) => i['entity_type'] === 'CASE')).toHaveLength(0);
    warn.mockRestore();
  });

  it('a tenant member cannot log a staff report', async () => {
    table.put({ PK: 'USER#tenant-a', SK: 'MEMBERSHIP#org-a', entity_type: 'MEMBERSHIP', user_id: 'tenant-a', org_id: 'org-a', role: 'tenant', status: 'active', created_at: 'x' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await logReport(phoneReport(), 'tenant-a')).res.statusCode).toBe(404);
    warn.mockRestore();
  });

  it('refuses tenant contact details and reporter names (personal data, owner to decide)', async () => {
    expect((await logReport(phoneReport({ tenantContact: { phone: '07700 900000' } }))).res.statusCode).toBe(400);
    expect((await logReport(phoneReport({ reportedBy: { role: 'solicitor', name: 'A Solicitor' } }))).res.statusCode).toBe(400);
    expect(table.all().filter((i) => i['entity_type'] === 'CASE')).toHaveLength(0);
  });

  it('the case_opened event passes the hash-chain check and is in the evidence pack', async () => {
    const { body } = await logReport(phoneReport({ channel: 'letter_of_claim', reportedBy: { role: 'solicitor' } }));
    const events = await loadAllEvents(body.caseId);
    expect(events[0]?.event_type).toBe('case_opened');
    expect(verifyChain(events).valid).toBe(true);

    const pack = await exportPack.handler(apiEvent('admin-a', { path: { caseId: body.caseId } }));
    expect(JSON.parse(pack.body!).manifest.chainValidAtExport).toBe(true);
    const zip = s3Mock.commandCalls(PutObjectCommand)[0]!.args[0].input.Body as Uint8Array;
    const ledger = JSON.parse(new TextDecoder().decode((await readZip(zip)).get('technical-proof/ledger.json')));
    expect(ledger.events[0]).toMatchObject({ seq: 0, event_type: 'case_opened' });
  });

  it('the queue filters by channel ("app" = tenant app reports)', async () => {
    await logReport(phoneReport());
    await logReport(phoneReport({ channel: 'letter_of_claim', reportedBy: { role: 'solicitor' } }));
    const q = async (channel: string) => JSON.parse((await listCases.handler(apiEvent('admin-a', { query: { orgId: 'org-a', channel } }))).body!);
    expect((await q('phone')).cases).toHaveLength(1);
    expect((await q('letter_of_claim')).cases[0].channel).toBe('letter_of_claim');
    expect((await q('app')).cases).toHaveLength(0);
    expect((await listCases.handler(apiEvent('admin-a', { query: { orgId: 'org-a', channel: 'fax' } }))).statusCode).toBe(400);
  });
});

describe('Link a tenant', () => {
  it('a tenant who redeems a case-linked invite sees the case and its full timeline in their list', async () => {
    const { body: opened } = await logReport(phoneReport());
    const inviteRes = await createInvite.handler(
      apiEvent('admin-a', { path: { orgId: 'org-a', propertyId: 'prop-a' }, body: { caseId: opened.caseId } }),
    );
    expect(inviteRes.statusCode).toBe(201);
    const { code } = JSON.parse(inviteRes.body!);

    const redeemRes = await redeemInvite.handler(apiEvent('tenant-new', { body: { code } }));
    expect(redeemRes.statusCode).toBe(200);
    expect(JSON.parse(redeemRes.body!).linkedCaseId).toBe(opened.caseId);

    const mine = JSON.parse((await listCases.handler(apiEvent('tenant-new'))).body!).cases;
    expect(mine.map((c: { caseId: string }) => c.caseId)).toEqual([opened.caseId]);

    const timeline = await getCaseEvents.handler(apiEvent('tenant-new', { path: { caseId: opened.caseId } }));
    expect(timeline.statusCode).toBe(200);
    const types = JSON.parse(timeline.body!).events.map((e: { eventType: string }) => e.eventType);
    expect(types).toEqual(expect.arrayContaining(['case_opened', 'invite_created', 'tenant_linked']));
    // The invite code itself is never written to the ledger.
    expect(timeline.body).not.toContain(code);
    expect(verifyChain(await loadAllEvents(opened.caseId)).valid).toBe(true);
  });

  it('a case from another org, or another property, cannot be linked', async () => {
    const { body: opened } = await logReport(phoneReport());
    const other = await createInvite.handler(apiEvent('admin-b', { path: { orgId: 'org-b', propertyId: 'prop-b' }, body: { caseId: opened.caseId } }));
    expect(other.statusCode).toBe(404);
    table.put({ PK: 'ORG#org-a', SK: 'PROPERTY#prop-a2', entity_type: 'PROPERTY', property_id: 'prop-a2', org_id: 'org-a', address_lines: ['x'], postcode: 'SW1A 1AA', created_at: '2026-01-01T00:00:00.000Z' });
    const wrongProperty = await createInvite.handler(apiEvent('admin-a', { path: { orgId: 'org-a', propertyId: 'prop-a2' }, body: { caseId: opened.caseId } }));
    expect(wrongProperty.statusCode).toBe(400);
  });
});

describe('Day Zero label and validation helpers', () => {
  it('a letter_of_claim case says a solicitor\'s letter started the time limits; other channels just say they start', () => {
    expect(openingMilestone('letter_of_claim')).toBe("Solicitor's letter received: time limits start");
    expect(openingMilestone('phone')).toBe('Time limits start');
    expect(openingMilestone(undefined)).toBe('Time limits start');
  });

  it('isLoggedLate: within the first working day after awareness is fine; later needs a reason', () => {
    const fri = new Date('2026-12-11T10:00:00.000Z');
    expect(isLoggedLate(fri, new Date('2026-12-14T23:59:00.000Z'), holidays)).toBe(false); // Mon, the 1st working day after
    expect(isLoggedLate(fri, new Date('2026-12-15T00:00:01.000Z'), holidays)).toBe(true);
    // Christmas Eve 2026 (Thu): the next working day is Tue 29 Dec (25 Dec and the 28 Dec substitute day are holidays).
    const xmasEve = new Date('2026-12-24T12:00:00.000Z');
    expect(isLoggedLate(xmasEve, new Date('2026-12-29T22:00:00.000Z'), holidays)).toBe(false);
    expect(isLoggedLate(xmasEve, new Date('2026-12-30T09:00:00.000Z'), holidays)).toBe(true);
  });

  it('checkStaffReport rejects bad channels, roles, categories and times', () => {
    const ctx = { now: NOW, holidays };
    expect(checkStaffReport(phoneReport({ channel: 'fax' }), ctx).ok).toBe(false);
    expect(checkStaffReport(phoneReport({ reportedBy: { role: 'neighbour' } }), ctx).ok).toBe(false);
    expect(checkStaffReport(phoneReport({ hazardCategory: 'gas_smell' }), ctx).ok).toBe(false);
    expect(checkStaffReport(phoneReport({ awarenessAt: '16/12/2026' }), ctx).ok).toBe(false);
    expect(checkStaffReport(phoneReport({ awarenessAt: '2026-12-16T09:30:00' }), ctx).ok).toBe(false); // no time zone
    expect(checkStaffReport(phoneReport({ awarenessReason: 'short' }), ctx).ok).toBe(false);
    const ok = checkStaffReport(phoneReport({ hazardCategory: 'other_hhsrs', reportedAsEmergency: undefined }), ctx);
    expect(ok.ok && ok.report.reportedAsEmergency).toBe(true);
  });

  it('state machine: case_opened moves draft to reported, and only from draft', () => {
    expect(applyEvent('draft', 'case_opened', {})).toEqual({ ok: true, nextState: 'reported', isTransition: true });
    expect(applyEvent('reported', 'case_opened', {}).ok).toBe(false);
  });
});
