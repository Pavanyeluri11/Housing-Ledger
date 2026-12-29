import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { findBannedWord, AiGuardrailViolationError, AiSchemaValidationError } from '../src/ai/guardrails.js';
import { bedrockModelId, DEFAULT_BEDROCK_MODEL_ID, parseModelJson } from '../src/ai/bedrock.js';
import { validateAndGuardReportSummary, generateReportSummary } from '../src/ai/report-summary.js';
import { validateWrittenSummary, draftWrittenSummary } from '../src/ai/written-summary.js';
import { findAllBannedWords } from '../src/ai/guardrails.js';
import { checkPhotoQuality } from '../src/ai/photo-quality-check.js';

const bedrock = new BedrockRuntimeClient({});
const bedrockMock = mockClient(bedrock);

function modelReplies(json: unknown) {
  const text = typeof json === 'string' ? json : JSON.stringify(json);
  bedrockMock.on(InvokeModelCommand).resolves({ body: new TextEncoder().encode(JSON.stringify({ content: [{ text }] })) as never });
}

beforeEach(() => bedrockMock.reset());
afterEach(() => {
  delete process.env['BEDROCK_MODEL_ID'];
});

describe('guardrails: whole-word banned-word matching', () => {
  it('matches banned words case-insensitively', () => {
    expect(findBannedWord('This is URGENT')).toBe('urgent');
    expect(findBannedWord('a risk  level of 3')).toBe('risk level');
  });
  it('does not match banned words inside other words', () => {
    expect(findBannedWord('the majority of the wall')).toBeUndefined();
    expect(findBannedWord('a minority of tiles')).toBeUndefined();
  });
});

describe('bedrock model selection', () => {
  it('uses BEDROCK_MODEL_ID from the environment (set per region by infra)', () => {
    process.env['BEDROCK_MODEL_ID'] = 'au.anthropic.claude-haiku-4-5-20251001-v1:0';
    expect(bedrockModelId()).toBe('au.anthropic.claude-haiku-4-5-20251001-v1:0');
  });
  it('falls back to the EU profile', () => {
    expect(bedrockModelId()).toBe(DEFAULT_BEDROCK_MODEL_ID);
  });
  it('sends the configured model ID to Bedrock', async () => {
    process.env['BEDROCK_MODEL_ID'] = 'au.anthropic.claude-haiku-4-5-20251001-v1:0';
    modelReplies({ summary: 'Tenant reports black spots on a bedroom wall.', key_facts: [], photo_observations: [] });
    await generateReportSummary({ hazard_type: 'damp_mould' }, [], bedrock);
    expect(bedrockMock.commandCalls(InvokeModelCommand)[0]!.args[0].input.modelId).toBe('au.anthropic.claude-haiku-4-5-20251001-v1:0');
  });
  it('accepts JSON wrapped in a markdown fence', () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
});

describe('photo check: skips images Claude cannot read', () => {
  it('skips HEIC without calling the model', async () => {
    const outcome = await checkPhotoQuality('p1', Buffer.from('x').toString('base64'), 'image/heic', bedrock);
    expect(outcome).toMatchObject({ skipped: true, reason: 'unsupported_image_type: image/heic' });
    expect(bedrockMock.commandCalls(InvokeModelCommand)).toHaveLength(0);
  });
});

describe('report summary (PRD section 7 item 2)', () => {
  const valid = {
    summary: 'The tenant reports black spotting on the bedroom wall behind the wardrobe, present for 1-6 months.',
    key_facts: ['Room: bedroom', 'Getting worse: yes'],
    photo_observations: ['Dark spotting near the ceiling'],
  };

  it('accepts a neutral summary', () => {
    expect(validateAndGuardReportSummary(valid).key_facts).toHaveLength(2);
  });
  it('AC-10: rejects a summary that judges severity', () => {
    expect(() => validateAndGuardReportSummary({ ...valid, summary: 'A serious case of mould.' })).toThrow(AiGuardrailViolationError);
  });
  it('AC-10: scans every list item', () => {
    expect(() => validateAndGuardReportSummary({ ...valid, photo_observations: ['Looks dangerous'] })).toThrow(AiGuardrailViolationError);
  });
  it('rejects a summary over 80 words', () => {
    const long = Array.from({ length: 81 }, () => 'word').join(' ');
    expect(() => validateAndGuardReportSummary({ ...valid, summary: long })).toThrow(AiSchemaValidationError);
  });
  it('rejects too many key facts', () => {
    expect(() => validateAndGuardReportSummary({ ...valid, key_facts: Array(7).fill('fact') })).toThrow(AiSchemaValidationError);
  });
  it('AC-09: a model error becomes a skip, never a throw', async () => {
    bedrockMock.on(InvokeModelCommand).rejects(new Error('boom'));
    const outcome = await generateReportSummary({ hazard_type: 'damp_mould' }, [], bedrock);
    expect(outcome).toMatchObject({ skipped: true, reason: 'model_error' });
    expect(outcome.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('a guardrail violation becomes a skip with the reason recorded', async () => {
    modelReplies({ ...valid, summary: 'This is urgent.' });
    const outcome = await generateReportSummary({ hazard_type: 'damp_mould' }, [], bedrock);
    expect(outcome.skipped).toBe(true);
    expect(outcome.reason).toMatch(/^guardrail_violation/);
  });
  it('sends at most 4 photos', async () => {
    modelReplies(valid);
    const photos = Array.from({ length: 6 }, (_, i) => ({ attachmentId: `a${i}`, mimeType: 'image/jpeg', base64: 'eA==' }));
    const outcome = await generateReportSummary({ hazard_type: 'damp_mould' }, photos, bedrock);
    expect(outcome.photoIds).toEqual(['a0', 'a1', 'a2', 'a3']);
    const body = JSON.parse(bedrockMock.commandCalls(InvokeModelCommand)[0]!.args[0].input.body as string);
    expect(body.messages[0].content.filter((c: { type: string }) => c.type === 'image')).toHaveLength(4);
  });
});

describe('written summary draft v2 (FR-17, HL-005 template)', () => {
  const notes = 'Inspected 3 Dec. Significant mould behind wardrobe from a failed extractor fan. Fan to be replaced. Area treated with mould wash today.';
  const draft = {
    subject: 'Findings from our visit',
    sections: {
      safety_steps: 'We treated the affected area with mould wash.',
      fixing: 'We will replace the extractor fan. We aim to start this by [ADD DATE] and complete it by [ADD DATE].',
      preventing: 'We will check the ventilation in the room.',
      staying_safe: '',
    },
  };
  const ctx = { caseRef: 'HL-1', hazardLabel: 'Damp and mould', reportedOn: '1 December 2026', investigationNotes: notes, orgName: 'Fake Homes' };

  it('accepts section text and lets staff\'s own judgement words through', () => {
    const ok = validateWrittenSummary({ ...draft, sections: { ...draft.sections, fixing: 'This is the significant mould we found.' } }, notes);
    expect(ok.sections.fixing).toContain('significant');
    expect(ok.sections.staying_safe).toBeUndefined();
  });
  it('rejects judgement words the model introduced itself (existing guardrail)', () => {
    expect(() => validateWrittenSummary({ ...draft, sections: { fixing: 'This is urgent and dangerous.' } }, notes)).toThrow(AiGuardrailViolationError);
  });
  it('rejects a date the staff notes do not contain (never invent dates)', () => {
    expect(() => validateWrittenSummary({ ...draft, sections: { fixing: 'We will replace the fan on 12 January.' } }, notes)).toThrow(AiSchemaValidationError);
    expect(() => validateWrittenSummary({ ...draft, sections: { fixing: 'We will come on Monday.' } }, notes)).toThrow(AiSchemaValidationError);
    expect(validateWrittenSummary({ ...draft, sections: { safety_steps: 'We inspected on 3 Dec.' } }, notes).sections.safety_steps).toContain('3 Dec');
  });
  it('rejects a section over 120 words', () => {
    const long = Array.from({ length: 121 }, () => 'word').join(' ');
    expect(() => validateWrittenSummary({ ...draft, sections: { fixing: long } }, notes)).toThrow(AiSchemaValidationError);
  });
  it('the draft for a fixture case has headings 1 (What we found), "Fixing the problem" and "Complaints process", placeholders, and no banned words beyond staff\'s', async () => {
    modelReplies(draft);
    const outcome = await draftWrittenSummary(ctx, bedrock);
    expect(outcome.promptVersion).toBe('written-summary-v2');
    const body = outcome.result!.body;
    expect(body).toMatch(/^1\. What we found$/m);
    expect(body).toMatch(/^\d\. Fixing the problem$/m);
    expect(body).toMatch(/^\d\. Complaints process$/m);
    expect(body).toContain('Housing Ombudsman');
    expect(body).toContain(notes); // the finding is staff's own text, verbatim
    expect(body).toContain('[SAY WHETHER THE INVESTIGATION IDENTIFIED A SIGNIFICANT OR EMERGENCY HAZARD]');
    expect(body).toContain('[HOW TO CONTACT US]');
    const allowed = new Set(findAllBannedWords(notes));
    for (const section of Object.values(outcome.result!.sections)) {
      expect(findAllBannedWords(section).filter((w) => !allowed.has(w))).toEqual([]);
    }
  });
  it('a timeout becomes a skip', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    bedrockMock.on(InvokeModelCommand).rejects(abort);
    expect(await draftWrittenSummary(ctx, bedrock)).toMatchObject({ skipped: true, reason: 'timeout' });
  });
});
