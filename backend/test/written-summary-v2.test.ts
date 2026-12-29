/**
 * HL-005: written summary v2 (government template, required contents,
 * "given" record) and the works-completed exemption. Covers the roadmap
 * "Done when" list end to end through the real handlers.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { FakeTable } from './fake-table.js';

const { ddb } = await import('../src/db/client.js');
const { s3Client } = await import('../src/db/s3-client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
mockClient(s3Client as unknown as S3Client);
const staffOpenCase = await import('../src/handlers/staff-open-case.js');
const addEvent = await import('../src/handlers/add-case-event.js');
const verify = await import('../src/handlers/verify-case.js');
const getCaseEvents = await import('../src/handlers/get-case-events.js');
const getCase = await import('../src/handlers/get-case.js');
const { loadAllEvents } = await import('../src/db/case-store.js');
const { contentHashOf } = await import('../src/notifications/written-summary-hash.js');
const tpl = await import('../src/notifications/written-summary-template.js');
const { summaryWindowEnd, openInvestigation } = await import('../src/domain/written-summary-rules.js');
const { sealEvent, GENESIS_HASH } = await import('../src/ledger/hash-chain.js');
const { AWAAB_PHASE_2_R2_RULE_SET } = await import('../src/clock/rule-sets/awaab-phase-2-r2.js');
const { loadFallbackHolidaySet } = await import('../src/clock/bank-holidays.js');
const { AWAAB_PHASE_2_RULE_SET } = await import('../src/clock/rule-sets/awaab-phase-2.js');
const { computeDeadlines } = await import('../src/clock/rule-engine.js');

const holidays = loadFallbackHolidaySet();
let table: FakeTable;

function setNow(iso: string) {
  vi.setSystemTime(new Date(iso));
}

beforeEach(() => {
  ddbMock.reset();
  table = new FakeTable();
  table.attach(ddbMock as never);
  vi.useFakeTimers({ now: new Date('2027-01-11T09:00:00.000Z'), toFake: ['Date'] });
  const m = { entity_type: 'MEMBERSHIP', user_id: 'staff-1', org_id: 'org-1', role: 'staff', status: 'active', created_at: 'x' };
  table.put({ PK: 'USER#staff-1', SK: 'MEMBERSHIP#org-1', ...m });
  table.put({ PK: 'ORG#org-1', SK: 'MEMBERSHIP#staff-1', ...m });
  table.put({ PK: 'ORG#org-1', SK: 'ORG#META', entity_type: 'ORG', org_id: 'org-1', name: 'Fake Homes', repairs_email: 'x', emergency_phone: '0', created_at: 'x' });
  table.put({ PK: 'ORG#org-1', SK: 'PROPERTY#p1', entity_type: 'PROPERTY', property_id: 'p1', org_id: 'org-1', address_lines: ['1 High St'], postcode: 'SW1A 1AA', created_at: '2026-01-01T00:00:00.000Z' });
});

afterEach(() => {
  vi.useRealTimers();
});

function apiEvent(userId: string, opts: { path?: Record<string, string>; body?: unknown } = {}) {
  return {
    pathParameters: opts.path ?? {},
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    requestContext: { authorizer: { jwt: { claims: { sub: userId }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

async function post(caseId: string, eventType: string, payload: Record<string, unknown> = {}) {
  const res = await addEvent.handler(apiEvent('staff-1', { path: { caseId }, body: { eventType, payload } }));
  return { status: res.statusCode, body: JSON.parse(res.body ?? '{}') };
}

/** Mon 11 Jan 2027: open a significant case and log the investigation. */
async function investigatedCase(): Promise<string> {
  const res = await staffOpenCase.handler(
    apiEvent('staff-1', {
      path: { orgId: 'org-1' },
      body: { propertyId: 'p1', channel: 'phone', awarenessAt: '2027-01-11T08:30:00.000Z', reportedBy: { role: 'tenant' }, hazardCategory: 'damp_mould' },
    }),
  );
  const caseId = JSON.parse(res.body!).caseId as string;
  expect((await post(caseId, 'classified', { classification: 'significant' })).status).toBe(201);
  expect((await post(caseId, 'investigation_logged', { findings: 'Mould behind the wardrobe from a failed extractor fan.' })).status).toBe(201);
  return caseId;
}

const goodSummary = (overrides: Record<string, unknown> = {}) => ({
  hazardFound: true,
  hazardLevel: 'significant',
  finding: 'Mould behind the wardrobe, caused by a failed extractor fan.',
  sections: { safety_steps: 'We treated the area with mould wash.' },
  actions: [{ kind: 'safety_work', description: 'Replace the extractor fan', targetBegin: '2027-01-13', targetComplete: '2027-01-14' }],
  landlordContact: 'Phone 0300 000 0000 (Mon to Fri, 9am to 5pm), or write to Repairs, 1 Example Road.',
  method: 'post',
  ...overrides,
});

const countEvents = (caseId: string) => table.all().filter((i) => i['entity_type'] === 'CASE_EVENT' && i['case_id'] === caseId).length;

describe('summary_sent validation (400, no ledger write)', () => {
  it('a leftover [PLACEHOLDER] cannot be sent', async () => {
    const caseId = await investigatedCase();
    const before = countEvents(caseId);
    const r = await post(caseId, 'summary_sent', goodSummary({ sections: { fixing: 'We will start on [ADD DATE].' } }));
    expect(r.status).toBe(400);
    expect(r.body.message).toContain('[ADD DATE]');
    expect(countEvents(caseId)).toBe(before);
  });

  it('no actions and no no-action reason cannot be sent', async () => {
    const caseId = await investigatedCase();
    const before = countEvents(caseId);
    const r = await post(caseId, 'summary_sent', goodSummary({ actions: [] }));
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/at least one action|no action/i);
    expect(countEvents(caseId)).toBe(before);
  });

  it('an action needs both a target begin and complete date; a finding and contact are required', async () => {
    const caseId = await investigatedCase();
    const r = await post(caseId, 'summary_sent', goodSummary({ finding: '', landlordContact: '', actions: [{ kind: 'safety_work', description: 'Fix', targetBegin: '2027-01-13' }] }));
    expect(r.status).toBe(400);
    const errors: string[] = r.body.details.errors;
    expect(errors.some((e) => /finding/i.test(e))).toBe(true);
    expect(errors.some((e) => /contact/i.test(e))).toBe(true);
    expect(errors.some((e) => /target date to complete/i.test(e))).toBe(true);
  });

  it('a no-action reason instead of actions is accepted', async () => {
    const caseId = await investigatedCase();
    const r = await post(caseId, 'summary_sent', goodSummary({ hazardFound: false, hazardLevel: undefined, actions: [], noActionReason: 'The damp was from drying clothes; the fan works and the walls are dry.' }));
    expect(r.status).toBe(201);
  });

  it('an email address in the letter is refused (it would be stored in the permanent record)', async () => {
    const caseId = await investigatedCase();
    const r = await post(caseId, 'summary_sent', goodSummary({ landlordContact: 'repairs@example.org' }));
    expect(r.status).toBe(400);
  });
});

describe('the "given" record', () => {
  it('given by post on day 3 but logged on day 5 counts as met, and the payload keeps both dates', async () => {
    const caseId = await investigatedCase(); // investigation logged Mon 11 Jan
    // Day 3 = Thu 14 Jan; logged on day 5 = Mon 18 Jan.
    setNow('2027-01-18T10:00:00.000Z');
    const late = await post(caseId, 'summary_sent', goodSummary({ givenAt: '2027-01-14T11:00:00.000Z' }));
    expect(late.status).toBe(400); // more than 1 working day earlier: a reason is required
    expect(late.body.message).toContain('givenAtReason');

    const r = await post(caseId, 'summary_sent', goodSummary({ givenAt: '2027-01-14T11:00:00.000Z', givenAtReason: 'Posted on Thursday; the system was down until Monday.' }));
    expect(r.status).toBe(201);

    const events = await loadAllEvents(caseId);
    const sent = events.find((e) => e.event_type === 'summary_sent')!;
    expect(sent.at).toBe('2027-01-18T10:00:00.000Z');
    expect(sent.payload).toMatchObject({ givenAt: '2027-01-14T11:00:00.000Z', method: 'post', givenBy: 'staff-1', given_logged_late: true, templateVersion: tpl.WRITTEN_SUMMARY_TEMPLATE_VERSION });

    const caseRes = JSON.parse((await getCase.handler(apiEvent('staff-1', { path: { caseId } }))).body!);
    const deadline = caseRes.case.deadlines.find((d: { ruleId: string }) => d.ruleId === 'written_summary_3wd');
    expect(deadline.dueAt).toBe('2027-01-14T23:59:59.000Z');
    expect(deadline.status).toBe('met');
  });

  it('givenAt in the future, or before the investigation, is refused; method must be one of the five', async () => {
    const caseId = await investigatedCase();
    expect((await post(caseId, 'summary_sent', goodSummary({ givenAt: '2027-01-12T09:00:00.000Z' }))).status).toBe(400);
    expect((await post(caseId, 'summary_sent', goodSummary({ givenAt: '2027-01-10T09:00:00.000Z', givenAtReason: 'This is before the investigation' }))).status).toBe(400);
    expect((await post(caseId, 'summary_sent', goodSummary({ method: 'carrier_pigeon' }))).status).toBe(400);
  });
});

describe('contentHash', () => {
  it('matches a re-hash of the text the tenant sees, and /verify checks it', async () => {
    const caseId = await investigatedCase();
    expect((await post(caseId, 'summary_sent', goodSummary())).status).toBe(201);

    // What the tenant sees: the summary text in the event payload.
    const tenantView = JSON.parse((await getCaseEvents.handler(apiEvent('staff-1', { path: { caseId } }))).body!).events;
    const sent = tenantView.find((e: { eventType: string }) => e.eventType === 'summary_sent');
    expect(contentHashOf(sent.payload.summary)).toBe(sent.payload.contentHash);
    expect(sent.payload.summary).toMatch(/^1\. What we found$/m);
    expect(sent.payload.summary).toContain('We aim to start this by 13 January 2027 and complete it by 14 January 2027.');

    const ok = JSON.parse((await verify.handler(apiEvent('staff-1', { path: { caseId } }))).body!);
    expect(ok.summaries).toEqual([{ seq: sent.seq, valid: true }]);
    expect(ok.overallValid).toBe(true);
  });

  it('/verify flags a summary whose stored hash does not match its text', async () => {
    const caseId = await investigatedCase();
    await post(caseId, 'summary_sent', goodSummary());
    const tampered = table.all().find((i) => i['event_type'] === 'summary_sent')!;
    const payload = tampered['payload'] as Record<string, unknown>;
    table.put({ ...tampered, payload: { ...payload, contentHash: contentHashOf('something else') } });
    const res = JSON.parse((await verify.handler(apiEvent('staff-1', { path: { caseId } }))).body!);
    expect(res.summaries[0].valid).toBe(false);
    expect(res.overallValid).toBe(false);
  });
});

describe('works_completed_notice (exemption)', () => {
  const notice = (overrides: Record<string, unknown> = {}) => ({ method: 'in_person', summary: 'We told you the fan was replaced and the area treated. No further work is needed.', ...overrides });

  it('is rejected while any required work is still open', async () => {
    const caseId = await investigatedCase();
    const before = countEvents(caseId);
    const r = await post(caseId, 'works_completed_notice', notice());
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/safety work/);
    expect(countEvents(caseId)).toBe(before);

    expect((await post(caseId, 'made_safe', { summary_exempt: true })).status).toBe(201);
    const stillOpen = await post(caseId, 'works_completed_notice', notice());
    expect(stillOpen.status).toBe(400);
    expect(stillOpen.body.message).toMatch(/preventative work/);
  });

  it('is rejected if the works were completed after the 3-working-day window', async () => {
    const caseId = await investigatedCase(); // Mon 11 Jan; window ends Thu 14 Jan 23:59:59
    await post(caseId, 'made_safe', { summary_exempt: true });
    setNow('2027-01-15T09:00:00.000Z');
    await post(caseId, 'spw_completed');
    const r = await post(caseId, 'works_completed_notice', notice({ givenAt: '2027-01-15T09:00:00.000Z' }));
    expect(r.status).toBe(400);
  });

  it('is accepted when all works were done within 3 working days, and the deadline shows "not required"', async () => {
    const caseId = await investigatedCase();
    setNow('2027-01-12T10:00:00.000Z');
    expect((await post(caseId, 'made_safe', { summary_exempt: true })).status).toBe(201);
    expect((await post(caseId, 'spw_begun')).status).toBe(201);
    expect((await post(caseId, 'spw_completed')).status).toBe(201);
    const r = await post(caseId, 'works_completed_notice', notice());
    expect(r.status).toBe(201);

    const caseRes = JSON.parse((await getCase.handler(apiEvent('staff-1', { path: { caseId } }))).body!);
    const d = caseRes.case.deadlines.find((x: { ruleId: string }) => x.ruleId === 'written_summary_3wd');
    expect(d.status).toBe('not_required');
    // Stays "not required" even after the window has passed.
    setNow('2027-02-01T09:00:00.000Z');
    const events = await loadAllEvents(caseId);
    const { ruleSetByVersion } = await import('../src/clock/select-rule-set.js');
    const ds = computeDeadlines(ruleSetByVersion(caseRes.case.ruleSetVersion), events, holidays, new Date());
    expect(ds.find((x) => x.rule_id === 'written_summary_3wd')?.status).toBe('not_required');
    const sent = events.find((e) => e.event_type === 'works_completed_notice')!;
    expect(sent.payload['written_summary']).toBe('not_required_all_works_completed');
    expect(contentHashOf(sent.payload['summary'] as string)).toBe(sent.payload['contentHash']);
  });
});

describe('one summary per investigation', () => {
  // A second investigation_logged needs HL-004 (renewed/further
  // investigations, still "proposed"), so the state machine can't produce
  // one yet. The clock and the "which investigation is this summary for"
  // logic already handle it; tested here on a sealed event log.
  type In = { event_type: Parameters<typeof sealEvent>[0]['event_type']; at: string; payload?: Record<string, unknown> };
  function chain(inputs: In[]) {
    let prev = GENESIS_HASH;
    return inputs.map((e, seq) => {
      const sealed = sealEvent({ case_id: 'c', seq, actor_id: 'a', actor_role: 'landlord_staff', payload: {}, ...e }, prev);
      prev = sealed.hash;
      return sealed;
    });
  }
  const base: In[] = [
    { event_type: 'submitted', at: '2027-01-11T08:30:00.000Z', payload: { hazard_category: 'damp_mould' } },
    { event_type: 'classified', at: '2027-01-11T09:00:00.000Z', payload: { classification: 'significant' } },
    { event_type: 'investigation_logged', at: '2027-01-11T10:00:00.000Z' },
    { event_type: 'summary_sent', at: '2027-01-12T10:00:00.000Z', payload: { investigationSeq: 2, givenAt: '2027-01-12T10:00:00.000Z' } },
    { event_type: 'investigation_logged', at: '2027-01-13T10:00:00.000Z' },
  ];
  const now = new Date('2027-01-14T09:00:00.000Z');
  const summaryDeadlines = (events: ReturnType<typeof chain>) =>
    computeDeadlines(AWAAB_PHASE_2_R2_RULE_SET, events, holidays, now).filter((d) => d.rule_id.startsWith('written_summary_3wd'));

  it('a case with two investigation cycles requires two summaries or exemptions', () => {
    const one = summaryDeadlines(chain(base));
    expect(one.map((d) => [d.rule_id, d.status])).toEqual([
      ['written_summary_3wd', 'met'],
      ['written_summary_3wd__4', 'open'],
    ]);
    expect(one[1]!.description).toContain('investigation 2');
    expect(openInvestigation(chain(base))?.seq).toBe(4);

    const two = chain([...base, { event_type: 'works_completed_notice', at: '2027-01-14T08:00:00.000Z', payload: { investigationSeq: 4 } }]);
    expect(summaryDeadlines(two).map((d) => d.status)).toEqual(['met', 'not_required']);
    expect(openInvestigation(two)).toBeUndefined();
  });

  it('the first summary does not satisfy the second investigation, even if it was given later', () => {
    const late = chain([...base.slice(0, 3), { ...base[4]! }, { event_type: 'summary_sent', at: '2027-01-13T12:00:00.000Z', payload: { investigationSeq: 2 } }]);
    expect(summaryDeadlines(late).map((d) => d.status)).toEqual(['met', 'open']);
  });

  it('on the live API a second summary for the same investigation is refused', async () => {
    const caseId = await investigatedCase();
    expect((await post(caseId, 'summary_sent', goodSummary())).status).toBe(201);
    const again = await post(caseId, 'summary_sent', goodSummary());
    expect(again.status).toBe(400);
    expect(again.body.message).toContain('already has a written summary');
  });
});

describe('template and rules (pure)', () => {
  it('renders the government template headings in order, leaving out empty sections and renumbering', () => {
    const { text } = tpl.renderWrittenSummary(
      { hazardFound: true, hazardLevel: 'emergency', finding: 'A gas leak at the meter.', sections: {}, actions: [{ kind: 'preventative_work', description: 'Replace the pipework', targetBegin: '2027-01-20', targetComplete: '2027-01-27' }], landlordContact: 'Phone 0300 000 0000' },
      { caseRef: 'HL-1', hazardLabel: 'Fire or explosion', reportedOn: '11 January 2027', orgName: 'Fake Homes', letterDate: '12 January 2027' },
    );
    const headings = [...text.matchAll(/^(\d)\. (.+)$/gm)].map((m) => `${m[1]}. ${m[2]}`);
    expect(headings).toEqual(['1. What we found', '2. Stopping the problem coming back', '3. Complaints process']);
    expect(text).toContain('The investigation identified an emergency hazard.');
    expect(text).toContain('please contact us: Phone 0300 000 0000');
    expect(tpl.findPlaceholders(text)).toEqual([]);
  });

  it('the summary window is the end of the 3rd working day after the investigation (day 1 = the next day)', () => {
    // Wed 23 Dec 2026 -> Thu 24, Tue 29, Wed 30 (25 and 28 Dec are holidays).
    expect(summaryWindowEnd('2026-12-23T12:00:00.000Z', holidays).toISOString()).toBe('2026-12-30T23:59:59.000Z');
  });

  it('the original Phase 2 rule set is unchanged (published rule sets are never edited)', () => {
    const rule = AWAAB_PHASE_2_RULE_SET.rules.find((r) => r.rule_id === 'written_summary_3wd')!;
    expect(rule.perCycle).toBeUndefined();
    expect(rule.waivedBy).toEqual({ event: 'made_safe', payloadFlag: 'summary_exempt' });
  });
});
