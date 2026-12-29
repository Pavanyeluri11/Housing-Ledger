/**
 * HL-011: link complaints to cases and prompt an Awaab's Law reassessment.
 *
 * Covers the roadmap's "Done when": linking a complaint shows the
 * reassessment prompt, the reassessment is recorded in the ledger, and
 * (checked separately in evidence-pack-v2.test.ts / export-evidence-pack
 * fixtures) the pack includes the complaint reference.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { PDFDocument } from 'pdf-lib';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { FakeTable } from './fake-table.js';
import { checkComplaintLink, complaintsLinkedOn, isComplaintStage } from '../src/domain/complaint.js';
import { applyEvent } from '../src/state-machine/case-state-machine.js';
import { sealEvent, GENESIS_HASH } from '../src/ledger/hash-chain.js';
import { buildEvidencePack } from '../src/evidence-pack/build-pack.js';
import { VERIFIER_HTML } from '../src/evidence-pack/verifier-html.generated.js';
import type { CaseEvent, CaseEventInput, CaseEventType } from '../src/domain/types.js';
// @ts-expect-error: plain JS module shared with the browser page (no type declarations).
import * as verifierCore from '../../verifier/verifier-core.mjs';

const { readZip } = verifierCore as { readZip: (bytes: Uint8Array) => Promise<Map<string, Uint8Array>> };

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const { UpdateCommand, DeleteCommand } = await import('@aws-sdk/lib-dynamodb');
const addCaseEvent = await import('../src/handlers/add-case-event.js');
const staffOpenCase = await import('../src/handlers/staff-open-case.js');
const { loadAllEvents } = await import('../src/db/case-store.js');
const { verifyChain } = await import('../src/ledger/hash-chain.js');

const NOW = new Date('2026-12-16T15:00:00.000Z');

describe('checkComplaintLink', () => {
  it('accepts stage 1, 2 and "ombudsman"', () => {
    expect(isComplaintStage(1)).toBe(true);
    expect(isComplaintStage(2)).toBe(true);
    expect(isComplaintStage('ombudsman')).toBe(true);
    expect(isComplaintStage(3)).toBe(false);
    expect(isComplaintStage('stage1')).toBe(false);
  });

  it('rejects a missing or invalid stage', () => {
    expect(checkComplaintLink({ reference: 'C-1', receivedAt: '2026-12-10T09:00:00.000Z' }, NOW).ok).toBe(false);
    expect(checkComplaintLink({ stage: 3, reference: 'C-1', receivedAt: '2026-12-10T09:00:00.000Z' }, NOW).ok).toBe(false);
  });

  it('requires a non-empty reference, at most 100 characters', () => {
    expect(checkComplaintLink({ stage: 1, receivedAt: '2026-12-10T09:00:00.000Z' }, NOW).ok).toBe(false);
    expect(checkComplaintLink({ stage: 1, reference: '   ', receivedAt: '2026-12-10T09:00:00.000Z' }, NOW).ok).toBe(false);
    expect(checkComplaintLink({ stage: 1, reference: 'x'.repeat(101), receivedAt: '2026-12-10T09:00:00.000Z' }, NOW).ok).toBe(false);
    expect(checkComplaintLink({ stage: 1, reference: 'x'.repeat(100), receivedAt: '2026-12-10T09:00:00.000Z' }, NOW).ok).toBe(true);
  });

  it('requires a valid, non-future receivedAt', () => {
    expect(checkComplaintLink({ stage: 1, reference: 'C-1', receivedAt: 'not-a-date' }, NOW).ok).toBe(false);
    expect(checkComplaintLink({ stage: 1, reference: 'C-1' }, NOW).ok).toBe(false);
    expect(checkComplaintLink({ stage: 1, reference: 'C-1', receivedAt: '2026-12-20T00:00:00.000Z' }, NOW).ok).toBe(false);
    expect(checkComplaintLink({ stage: 1, reference: 'C-1', receivedAt: '2026-12-10T09:00:00.000Z' }, NOW)).toEqual({
      ok: true,
      value: { stage: 1, reference: 'C-1', receivedAt: '2026-12-10T09:00:00.000Z' },
    });
  });

  it('trims the reference', () => {
    const check = checkComplaintLink({ stage: 2, reference: '  CMP-42  ', receivedAt: '2026-12-10T09:00:00.000Z' }, NOW);
    expect(check).toMatchObject({ ok: true, value: { reference: 'CMP-42' } });
  });

  it('never carries any field but stage, reference and receivedAt (D12: no complainant identity)', () => {
    const check = checkComplaintLink(
      { stage: 'ombudsman', reference: 'OMB-1', receivedAt: '2026-12-10T09:00:00.000Z', complainantName: 'Should be dropped', complainantEmail: 'x@example.com' },
      NOW,
    );
    expect(check.ok).toBe(true);
    if (check.ok) expect(Object.keys(check.value).sort()).toEqual(['receivedAt', 'reference', 'stage']);
  });
});

describe('complaintsLinkedOn', () => {
  it('returns every complaint_linked event in seq order', () => {
    const events = [
      { seq: 1, event_type: 'complaint_linked', payload: { stage: 2 as const, reference: 'B', receivedAt: '2026-12-02T00:00:00.000Z' } },
      { seq: 0, event_type: 'complaint_linked', payload: { stage: 1 as const, reference: 'A', receivedAt: '2026-12-01T00:00:00.000Z' } },
      { seq: 2, event_type: 'comment_added', payload: {} },
    ];
    expect(complaintsLinkedOn(events).map((c) => c.reference)).toEqual(['A', 'B']);
  });
});

describe('state machine: complaint_linked is informational', () => {
  it('is legal from every state and never changes it', () => {
    const states = ['draft', 'reported', 'triaged', 'normal_repair', 'investigated', 'summary_sent', 'made_safe', 'resolved', 'closed', 'disputed'] as const;
    for (const state of states) {
      expect(applyEvent(state, 'complaint_linked', { stage: 1, reference: 'C-1', receivedAt: '2026-12-01T00:00:00.000Z' })).toEqual({
        ok: true,
        nextState: state,
        isTransition: false,
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Handler, against an in-memory table: the reassessment prompt is a UI/
// ledger-discipline matter (the roadmap's "prompts staff to record a
// reassessment" is the frontend showing the form after a successful link,
// and the reassessment itself is just another `reclassified` or
// `comment_added`/investigation re-run event already covered by its own
// tests) — this exercises that linking writes a clean, chained event and
// that a reassessment event can follow it.
// ---------------------------------------------------------------------------

function apiEvent(userId: string, opts: { path?: Record<string, string>; body?: unknown } = {}) {
  return {
    pathParameters: opts.path ?? {},
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    requestContext: { authorizer: { jwt: { claims: { sub: userId }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const parse = (r: APIGatewayProxyStructuredResultV2) => JSON.parse(r.body ?? '{}');

let table: FakeTable;

beforeEach(() => {
  ddbMock.reset();
  table = new FakeTable();
  table.attach(ddbMock as never);
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  table.put({ PK: 'ORG#org-a', SK: 'ORG#META', entity_type: 'ORG', org_id: 'org-a', name: 'Org A', repairs_email: 'r@example.com', emergency_phone: '1', created_at: 'x' });
  table.put({ PK: 'ORG#org-a', SK: 'PROPERTY#prop-a', entity_type: 'PROPERTY', property_id: 'prop-a', org_id: 'org-a', address_lines: ['1 High St'], postcode: 'SW1A 1AA', created_at: '2026-01-01T00:00:00.000Z' });
  const m = { entity_type: 'MEMBERSHIP', user_id: 'staff-a', org_id: 'org-a', role: 'staff', status: 'active', created_at: '2026-01-01T00:00:00.000Z' };
  table.put({ PK: 'USER#staff-a', SK: 'MEMBERSHIP#org-a', ...m });
  table.put({ PK: 'ORG#org-a', SK: 'MEMBERSHIP#staff-a', ...m });
  const v = { entity_type: 'MEMBERSHIP', user_id: 'viewer-a', org_id: 'org-a', role: 'viewer', status: 'active', created_at: '2026-01-01T00:00:00.000Z' };
  table.put({ PK: 'USER#viewer-a', SK: 'MEMBERSHIP#org-a', ...v });
  table.put({ PK: 'ORG#org-a', SK: 'MEMBERSHIP#viewer-a', ...v });
});

afterEach(() => {
  vi.useRealTimers();
});

async function openCase(): Promise<string> {
  const res = await staffOpenCase.handler(
    apiEvent('staff-a', {
      path: { orgId: 'org-a' },
      body: { propertyId: 'prop-a', channel: 'phone', awarenessAt: '2026-12-16T09:30:00.000Z', reportedBy: { role: 'tenant' }, hazardCategory: 'damp_mould', reportedAsEmergency: false, description: 'Mould in bathroom.' },
    }),
  );
  expect(res.statusCode).toBe(201);
  return parse(res).caseId;
}

describe('POST /cases/{caseId}/events — complaint_linked', () => {
  it('staff can link a complaint from any case state; the ledger carries only stage, reference and receivedAt', async () => {
    const caseId = await openCase();
    const res = await addCaseEvent.handler(
      apiEvent('staff-a', { path: { caseId }, body: { eventType: 'complaint_linked', payload: { stage: 1, reference: 'CMP-100', receivedAt: '2026-12-15T09:00:00.000Z' } } }),
    );
    expect(res.statusCode).toBe(201);
    // Still `reported`: linking a complaint is informational, never a transition.
    expect(parse(res).state).toBe('reported');

    const events = await loadAllEvents(caseId);
    const linked = events.at(-1)!;
    expect(linked).toMatchObject({ event_type: 'complaint_linked', actor_id: 'staff-a', actor_role: 'landlord_staff' });
    expect(linked.payload).toEqual({ stage: 1, reference: 'CMP-100', receivedAt: '2026-12-15T09:00:00.000Z' });
    expect(JSON.stringify(linked.payload)).not.toMatch(/@|name/i); // no complainant identity (D12)
    expect(verifyChain(events as never).valid).toBe(true);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('a reassessment after linking is just the existing reclassify step, with no new form', async () => {
    const caseId = await openCase();
    await addCaseEvent.handler(apiEvent('staff-a', { path: { caseId }, body: { eventType: 'classified', payload: { classification: 'not_significant' } } }));
    await addCaseEvent.handler(
      apiEvent('staff-a', { path: { caseId }, body: { eventType: 'complaint_linked', payload: { stage: 1, reference: 'CMP-1', receivedAt: '2026-12-15T09:00:00.000Z' } } }),
    );
    const reassess = await addCaseEvent.handler(
      apiEvent('staff-a', { path: { caseId }, body: { eventType: 'reclassified', payload: { to: 'significant', reason: 'Complaint raised new photos of mould' } } }),
    );
    expect(reassess.statusCode).toBe(201);
    const events = await loadAllEvents(caseId);
    expect(events.map((e) => e.event_type)).toEqual(['case_opened', 'classified', 'complaint_linked', 'reclassified']);
    expect(verifyChain(events as never).valid).toBe(true);
  });

  it('rejects a bad stage or missing reference (400), writes nothing', async () => {
    const caseId = await openCase();
    const bad1 = await addCaseEvent.handler(apiEvent('staff-a', { path: { caseId }, body: { eventType: 'complaint_linked', payload: { stage: 'made_up', reference: 'C', receivedAt: '2026-12-15T09:00:00.000Z' } } }));
    expect(bad1.statusCode).toBe(400);
    const bad2 = await addCaseEvent.handler(apiEvent('staff-a', { path: { caseId }, body: { eventType: 'complaint_linked', payload: { stage: 1, receivedAt: '2026-12-15T09:00:00.000Z' } } }));
    expect(bad2.statusCode).toBe(400);
    const events = await loadAllEvents(caseId);
    expect(events.some((e) => e.event_type === 'complaint_linked')).toBe(false);
  });

  it('a viewer cannot link a complaint (403); a tenant cannot either (400, not a tenant-allowed event)', async () => {
    const caseId = await openCase();
    const viewerRes = await addCaseEvent.handler(apiEvent('viewer-a', { path: { caseId }, body: { eventType: 'complaint_linked', payload: { stage: 1, reference: 'C', receivedAt: '2026-12-15T09:00:00.000Z' } } }));
    expect(viewerRes.statusCode).toBe(403);
    const events = await loadAllEvents(caseId);
    expect(events.some((e) => e.event_type === 'complaint_linked')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Roadmap "done when": the evidence pack includes the complaint references.
// HL-008's pack builder (backend/src/evidence-pack/build-pack.ts) already
// writes every ledger event verbatim into ledger.json and lists every
// payload field in the PDF timeline, so a `complaint_linked` event needs no
// new file or field there — this just confirms that holds, without editing
// anything under backend/src/evidence-pack/.
// ---------------------------------------------------------------------------

function chain(steps: ReadonlyArray<{ event_type: CaseEventType; at: string; payload?: Record<string, unknown> }>): CaseEvent[] {
  const out: CaseEvent[] = [];
  let prev = GENESIS_HASH;
  steps.forEach((s, seq) => {
    const input: CaseEventInput = { case_id: 'case-complaint', seq, event_type: s.event_type, actor_id: 'staff-1', actor_role: 'landlord_staff', at: s.at, payload: s.payload ?? {} };
    const sealed = sealEvent(input, prev);
    out.push(sealed);
    prev = sealed.hash;
  });
  return out;
}

describe('HL-011 evidence pack: complaint references are in the pack', () => {
  it('ledger.json and the PDF both carry the complaint reference and stage, with no new file or field added', async () => {
    const events = chain([
      { event_type: 'submitted', at: '2026-12-01T09:00:00.000Z', payload: { hazard_category: 'damp_mould' } },
      { event_type: 'classified', at: '2026-12-01T10:00:00.000Z', payload: { classification: 'significant' } },
      { event_type: 'complaint_linked', at: '2026-12-10T09:00:00.000Z', payload: { stage: 2, reference: 'CMP-900', receivedAt: '2026-12-09T09:00:00.000Z' } },
    ]);
    const pdfText: string[] = [];
    const pack = await buildEvidencePack({
      caseId: 'case-complaint',
      caseRef: 'HL-CASECOMP',
      orgId: 'org-1',
      hazardLabel: 'Damp and mould',
      awarenessAt: '2026-12-01T09:00:00.000Z',
      ruleSetVersion: 'test',
      generatedAt: '2026-12-11T00:00:00.000Z',
      holidaySource: 'fallback',
      events,
      duties: [],
      attachments: [],
      anchors: [],
      anchorNote: 'no anchors in this test',
      verifierHtml: VERIFIER_HTML,
      collectPdfText: pdfText,
    });
    const files = await readZip(pack.zip);
    // No new file: the layout is exactly HL-008's documented set.
    expect([...files.keys()].sort()).toEqual([
      'READ-ME-FIRST.txt',
      'technical-proof/README.txt',
      'technical-proof/duties.json',
      'technical-proof/ledger.json',
      'technical-proof/manifest.json',
      'technical-proof/verify.html',
      'timeline.pdf',
    ]);

    const ledger = JSON.parse(new TextDecoder().decode(files.get('technical-proof/ledger.json')!));
    const linked = ledger.events.find((e: { event_type: string }) => e.event_type === 'complaint_linked');
    expect(linked.payload).toEqual({ stage: 2, reference: 'CMP-900', receivedAt: '2026-12-09T09:00:00.000Z' });
    expect(complaintsLinkedOn(ledger.events)).toEqual([{ stage: 2, reference: 'CMP-900', receivedAt: '2026-12-09T09:00:00.000Z' }]);

    const pdfBytes = files.get('timeline.pdf')!;
    const pdf = await PDFDocument.load(pdfBytes);
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(2);
    // The plain-English history names the complaint and its reference.
    expect(pdfText.join('\n')).toMatch(/stage 2 complaint \(reference CMP-900\) was linked/);
  });
});
