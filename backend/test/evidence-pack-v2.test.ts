/**
 * HL-008: the evidence pack v2 and its offline verifier, tested against the
 * same fixtures. The verifier core (`verifier/verifier-core.mjs`) is the
 * exact code inlined into the shipped `verify.html`; it runs here on Node's
 * WebCrypto and DecompressionStream, the same APIs a browser provides.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { sealEvent, GENESIS_HASH } from '../src/ledger/hash-chain.js';
import { buildAnchorDocument } from '../src/anchoring/anchor.js';
import { buildEvidencePack, type PackInput } from '../src/evidence-pack/build-pack.js';
import { buildDutyTable, ENDEAVOURS_NOTE } from '../src/evidence-pack/duty-table.js';
import { selectAnchorDates, anchorDatesFromKeys, MAX_ANCHORS } from '../src/evidence-pack/anchors.js';
import { computeDeadlines } from '../src/clock/rule-engine.js';
import { AWAAB_PHASE_2_R2_RULE_SET } from '../src/clock/rule-sets/awaab-phase-2-r2.js';
import { loadFallbackHolidaySet } from '../src/clock/bank-holidays.js';
import { VERIFIER_HTML } from '../src/evidence-pack/verifier-html.generated.js';
import { jpegOrientation } from '../src/evidence-pack/pdf.js';
import type { CaseEvent, CaseEventInput, CaseEventType } from '../src/domain/types.js';
// @ts-expect-error: plain JS module shared with the browser page (no type declarations).
import * as verifier from '../../verifier/verifier-core.mjs';
// @ts-expect-error: plain JS build script (no type declarations).
import { buildVerifierHtml, buildVerifierModule } from '../../verifier/build.mjs';

const { verifyPack, readZip, canonicalize } = verifier as {
  verifyPack: (files: Map<string, Uint8Array>) => Promise<{ ok: boolean; failures: string[]; warnings: string[]; checks: { name: string; ok: boolean; detail: string; plain: string }[]; info: { firstBrokenSeq?: number } }>;
  readZip: (bytes: Uint8Array) => Promise<Map<string, Uint8Array>>;
  canonicalize: (value: unknown) => string;
};

const holidays = loadFallbackHolidaySet();
const CASE = 'c0ffee00-1111-4222-8333-444455556666';
const OTHER_CASE = 'aaaa0000-1111-4222-8333-444455556666';
const ORG = 'org-1';
const PHOTO = Uint8Array.from({ length: 2048 }, (_, i) => (i * 31 + 7) % 256);
const PHOTO_SHA = createHash('sha256').update(PHOTO).digest('hex');

type Step = { event_type: CaseEventType; at: string; payload?: Record<string, unknown> };

function chain(steps: readonly Step[], caseId = CASE): CaseEvent[] {
  const out: CaseEvent[] = [];
  let prev = GENESIS_HASH;
  steps.forEach((s, seq) => {
    const input: CaseEventInput = { case_id: caseId, seq, event_type: s.event_type, actor_id: 'staff-1', actor_role: 'landlord_staff', at: s.at, payload: s.payload ?? {} };
    const sealed = sealEvent(input, prev);
    out.push(sealed);
    prev = sealed.hash;
  });
  return out;
}

/** Phase 2 significant damp case: investigated in time, summary late. */
const STEPS: Step[] = [
  { event_type: 'submitted', at: '2026-12-14T09:00:00.000Z', payload: { hazard_category: 'damp_mould', rule_set_version: AWAAB_PHASE_2_R2_RULE_SET.version, description: 'Black mould in the back bedroom' } },
  { event_type: 'attachment_added', at: '2026-12-14T09:05:00.000Z', payload: { attachmentId: 'att-1', sha256: PHOTO_SHA, mime: 'image/jpeg', size: PHOTO.length } },
  { event_type: 'classified', at: '2026-12-15T10:00:00.000Z', payload: { classification: 'significant' } },
  { event_type: 'investigation_logged', at: '2026-12-16T10:00:00.000Z', payload: { findings: 'Mould on the north wall' } },
  { event_type: 'comment_added', at: '2026-12-17T11:00:00.000Z', payload: { text: 'Contractor booked' } },
];

const EVENTS = chain(STEPS);
const GENERATED_AT = '2027-01-20T12:00:00.000Z';

function anchorBytes(caseTail: { tailSeq: number; tailHash: string }, date: string): Uint8Array {
  const otherTail = chain([{ event_type: 'submitted', at: '2026-12-01T09:00:00.000Z' }], OTHER_CASE)[0]!;
  const doc = buildAnchorDocument({
    orgId: ORG,
    anchorDate: date,
    generatedAt: `${date}T07:00:00.000Z`,
    cases: [
      { caseId: CASE, ...caseTail },
      { caseId: OTHER_CASE, tailSeq: 0, tailHash: otherTail.hash },
    ],
  });
  return new TextEncoder().encode(JSON.stringify(doc, null, 2));
}

function packInput(overrides: Partial<PackInput> = {}): PackInput {
  const events = overrides.events ?? EVENTS;
  return {
    caseId: CASE,
    caseRef: 'HL-C0FFEE00',
    orgId: ORG,
    hazardLabel: 'Damp and mould',
    awarenessAt: '2026-12-14T09:00:00.000Z',
    ruleSetVersion: AWAAB_PHASE_2_R2_RULE_SET.version,
    generatedAt: GENERATED_AT,
    holidaySource: 'fallback',
    events,
    duties: buildDutyTable(computeDeadlines(AWAAB_PHASE_2_R2_RULE_SET, events, holidays, new Date(GENERATED_AT))),
    attachments: [{ attachmentId: 'att-1', mime: 'image/jpeg', addedAtSeq: 1, bytes: PHOTO }],
    anchors: [
      // Anchored on 15 Dec at seq 1, then on 18 Dec at seq 4.
      { anchorDate: '2026-12-15', bytes: anchorBytes({ tailSeq: 1, tailHash: EVENTS[1]!.hash }, '2026-12-15') },
      { anchorDate: '2026-12-18', bytes: anchorBytes({ tailSeq: 4, tailHash: EVENTS[4]!.hash }, '2026-12-18') },
    ],
    anchorNote: 'test anchors',
    verifierHtml: VERIFIER_HTML,
    ...overrides,
  };
}

async function unzipped(input = packInput()): Promise<Map<string, Uint8Array>> {
  const pack = await buildEvidencePack(input);
  return readZip(pack.zip);
}

type Report = Awaited<ReturnType<typeof verifyPack>>;
/** The expert-level wording of each failed check (what "Details for experts" shows). */
const technical = (r: Report): string[] => r.checks.filter((c) => !c.ok).map((c) => c.detail);

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const bytes = (s: string) => new TextEncoder().encode(s);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Rewrites manifest.json so its hash for `path` matches the (tampered) file: a careful forger's next step. */
function fixManifest(files: Map<string, Uint8Array>, path: string): void {
  const manifest = JSON.parse(text(files.get('technical-proof/manifest.json')!));
  manifest.files = manifest.files.map((f: { path: string }) => (f.path === path ? { ...f, sha256: sha(files.get(path)!) } : f));
  files.set('technical-proof/manifest.json', bytes(JSON.stringify(manifest)));
}

describe('HL-008 evidence pack ZIP', () => {
  it('has the documented layout, and manifest hashes match every file', async () => {
    const pack = await buildEvidencePack(packInput());
    const files = await readZip(pack.zip);
    expect([...files.keys()].sort()).toEqual([
      'READ-ME-FIRST.txt',
      'photos-and-documents/2026-12-14 photo 1.jpg',
      'technical-proof/README.txt',
      'technical-proof/anchors/2026-12-15.json',
      'technical-proof/anchors/2026-12-18.json',
      'technical-proof/duties.json',
      'technical-proof/ledger.json',
      'technical-proof/manifest.json',
      'technical-proof/verify.html',
      'timeline.pdf',
    ]);
    const manifest = JSON.parse(text(files.get('technical-proof/manifest.json')!));
    expect(manifest.schemaVersion).toBe('housingledger-evidence-pack-v2');
    for (const f of manifest.files) expect(sha(files.get(f.path)!)).toBe(f.sha256);
    expect(pack.packSha256).toBe(sha(pack.zip));
    // The photo is the original bytes, not re-encoded.
    expect(files.get('photos-and-documents/2026-12-14 photo 1.jpg')).toEqual(PHOTO);
    // ledger.json holds the events exactly as sealed.
    expect(JSON.parse(text(files.get('technical-proof/ledger.json')!)).events.map((e: CaseEvent) => e.hash)).toEqual(EVENTS.map((e) => e.hash));
  });

  it('renders a real PDF with the duty table first', async () => {
    const files = await unzipped();
    const pdf = files.get('timeline.pdf')!;
    expect(text(pdf.slice(0, 5))).toBe('%PDF-');
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(2);
    expect(doc.getTitle()).toBe('Case history HL-C0FFEE00');
  });

  it('is deterministic for the same input', async () => {
    const a = await buildEvidencePack(packInput());
    const b = await buildEvidencePack(packInput());
    expect(a.packSha256).toBe(b.packSha256);
  });

  it('lists a file that could not be read as missing, and the verifier fails on it', async () => {
    const pack = await buildEvidencePack(packInput({ attachments: [{ attachmentId: 'att-1', mime: 'image/jpeg', addedAtSeq: 1, bytes: undefined }] }));
    expect(pack.missingAttachments).toEqual(['photos-and-documents/2026-12-14 photo 1.jpg']);
    const report = await verifyPack(await readZip(pack.zip));
    expect(report.ok).toBe(false);
    expect(technical(report).join('\n')).toMatch(/event 1 \(att-1\) is not in this pack/);
    expect(report.failures[0]).toMatch(/^A photo or document that was added on 2026-12-14 09:05 UTC is missing from the pack/);
  });

  it('handles characters the PDF font cannot draw (the exact text stays in ledger.json)', async () => {
    const events = chain([...STEPS, { event_type: 'comment_added', at: '2026-12-18T09:00:00.000Z', payload: { text: 'Tenant said 🏠 “mould” ← here, ąę' } }]);
    const pack = await buildEvidencePack(packInput({ events }));
    const report = await verifyPack(await readZip(pack.zip));
    expect(report.ok).toBe(true);
  });
});

describe('HL-008 plain-English pack', () => {
  const BANNED = [/\bSHA/i, /hash/i, /seal/i, /merkle/i, /(?<!Housing)ledger/i, /\b[0-9a-f]{64}\b/i, /Entry #/i, /[a-z]+_[a-z_]+/];

  it('the PDF text contains no technical words and no 64-character codes', async () => {
    const drawn: string[] = [];
    const letter = 'Dear tenant, we found damp.';
    const events = chain([...STEPS, { event_type: 'summary_sent', at: '2026-12-20T09:00:00.000Z', payload: { summary: letter, contentHash: sha(bytes(letter)), givenAt: '2026-12-20T09:00:00.000Z', method: 'email' } }]);
    await buildEvidencePack(packInput({ events, collectPdfText: drawn }));
    const all = drawn.join('\n');
    expect(drawn.length).toBeGreaterThan(20);
    expect(all).toContain(letter);
    for (const re of BANNED) expect(all).not.toMatch(re);
  });

  it('each letter has a plain "In short" summary above the full text, built from what staff recorded', async () => {
    const drawn: string[] = [];
    const letter = 'Dear tenant, we found damp.';
    const events = chain([
      ...STEPS,
      {
        event_type: 'summary_sent',
        at: '2026-12-20T09:00:00.000Z',
        payload: {
          summary: letter,
          contentHash: sha(bytes(letter)),
          givenAt: '2026-12-20T09:00:00.000Z',
          method: 'email',
          contents: {
            hazardFound: true,
            hazardLevel: 'significant',
            actions: [{ kind: 'safety_work', description: 'Treat the damp wall', targetBegin: '2026-12-22', targetComplete: '2026-12-29' }],
          },
        },
      },
    ]);
    await buildEvidencePack(packInput({ events, collectPdfText: drawn }));
    const all = drawn.join('\n');
    const short = all.indexOf('In short');
    const full = all.indexOf('The full letter, as the tenant received it');
    expect(short).toBeGreaterThan(-1);
    expect(full).toBeGreaterThan(short);
    expect(all.indexOf(letter)).toBeGreaterThan(full);
    const summary = all.slice(short, full);
    expect(summary).toContain('The check found a serious problem: a risk to health or safety.');
    expect(summary).toContain('Repair to make it safe: Treat the damp wall.');
    expect(summary).toContain('Planned to start by 22 Dec 2026 and finish by 29 Dec 2026.');
    expect(summary).toContain('Sent to the tenant by email on 20 Dec 2026, 09:00.');
    for (const re of BANNED) expect(summary).not.toMatch(re);
  });

  it('the PDF reads as a case history: summary, time limits, story, files, about', async () => {
    const drawn: string[] = [];
    await buildEvidencePack(packInput({ collectPdfText: drawn, addressLines: ['1 High Street', 'AB1 2CD'], caseState: 'investigated' }));
    const all = drawn.join('\n');
    for (const needle of [
      'Case history',
      'HL-C0FFEE00',
      '1 High Street, AB1 2CD',
      'Damp and mould',
      '14 Dec 2026, 09:00',
      'The landlord has checked the problem.',
      'What the landlord had to do, and by when',
      'Time allowed',
      'Done in time',
      'Not done in time',
      'What happened',
      'The landlord checked the problem.',
      'Photos and documents',
      '2026-12-14 photo 1.jpg',
      'About this record',
      'technical-proof',
      'cannot be changed or deleted',
    ]) expect(all).toContain(needle);
    const order = ['Case history', 'What the landlord had to do', 'What happened', 'Photos and documents', 'About this record'].map((h) => all.indexOf(h));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('the PDF uses everyday words, not legal or technical jargon', async () => {
    const drawn: string[] = [];
    const letter = 'Dear tenant, we found damp.';
    const events = chain([...STEPS, { event_type: 'summary_sent', at: '2026-12-20T09:00:00.000Z', payload: { summary: letter, contentHash: sha(bytes(letter)), givenAt: '2026-12-20T09:00:00.000Z', method: 'email' } }]);
    await buildEvidencePack(packInput({ events, collectPdfText: drawn }));
    // The letter itself is copied exactly as sent, so check everything except it.
    const ours = drawn.filter((t) => t !== letter).join('\n');
    for (const jargon of [/significant hazard/i, /supplementary/i, /preventative/i, /statutory/i, /\bduty\b/i, /\bduties\b/i, /classif/i, /triage/i, /\bsection \d/i, /HHSRS/i, /became aware/i, /written summary/i, /investigat/i]) {
      expect(ours, String(jargon)).not.toMatch(jargon);
    }
  });

  it('draws JPEG and PNG photos into the PDF, in the timeline and the gallery', async () => {
    // A real 1x1 PNG: pdf-lib can embed it, so the PDF gains an image.
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    const events = chain(STEPS.map((s) => (s.event_type === 'attachment_added' ? { ...s, payload: { ...s.payload, sha256: sha(png), mime: 'image/png', size: png.length } } : s)));
    const drawn: string[] = [];
    const pack = await buildEvidencePack(packInput({ events, attachments: [{ attachmentId: 'att-1', mime: 'image/png', addedAtSeq: 1, bytes: png }], collectPdfText: drawn }));
    const pdf = (await readZip(pack.zip)).get('timeline.pdf')!;
    expect(text(pdf)).toMatch(/\/Subtype \/Image/);
    // The name appears under the photo in the timeline and in the gallery.
    expect(drawn.filter((t) => t === '2026-12-14 photo 1.png').length).toBe(2);
    expect(drawn.join('\n')).not.toMatch(/cannot be shown here/);
  });

  it('a photo the PDF cannot draw (e.g. HEIC) gets a note pointing to the original file', async () => {
    const drawn: string[] = [];
    const pack = await buildEvidencePack(packInput({ collectPdfText: drawn }));
    expect(text((await readZip(pack.zip)).get('timeline.pdf')!)).not.toMatch(/\/Subtype \/Image/);
    expect(drawn.join(' ')).toMatch(/cannot be shown here\. Open it from the photos-and-documents folder/);
  });

  it('reads the orientation of a sideways phone photo so it is drawn upright', () => {
    // FFD8, then an APP1 "Exif" block (big-endian TIFF) with one tag: orientation 6.
    const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0];
    const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, app1.length + 2, ...app1, 0xff, 0xda, 0, 2]);
    expect(jpegOrientation(jpeg)).toBe(6);
    expect(jpegOrientation(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1);
    expect(jpegOrientation(PHOTO)).toBe(1);
    expect(jpegOrientation(jpeg.slice(0, 20))).toBe(1);
  });

  it('READ-ME-FIRST.txt is five plain lines, and technical-proof has a README', async () => {
    const files = await unzipped();
    const lines = text(files.get('READ-ME-FIRST.txt')!).trim().split('\n');
    expect(lines.length).toBeLessThanOrEqual(5);
    expect(lines.join(' ')).toMatch(/timeline\.pdf/);
    expect(lines.join(' ')).toMatch(/photos-and-documents/);
    expect(lines.join(' ')).toMatch(/technical-proof/);
    expect(text(files.get('technical-proof/README.txt')!)).toMatch(/verify\.html/);
    expect([...files.keys()].filter((k) => !k.includes('/')).sort()).toEqual(['READ-ME-FIRST.txt', 'timeline.pdf']);
  });

  it('every check has a plain and an expert wording', async () => {
    const report = await verifyPack(await unzipped());
    expect(report.ok).toBe(true);
    expect(report.checks.every((c) => c.plain && c.detail)).toBe(true);
  });
});

describe('HL-008 offline verifier: untouched pack', () => {
  it('passes, checking chain, photo and both anchors', async () => {
    const report = await verifyPack(await unzipped());
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    const names = report.checks.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Files', 'Ledger chain', 'Photos and documents', 'Daily anchors']));
    expect(report.checks.find((c) => c.name === 'Daily anchors')!.detail).toMatch(/2 anchor\(s\) recompute correctly; 2 of them match/);
  });

  it('also passes on an unzipped folder (top folder added by the OS)', async () => {
    const files = await unzipped();
    const foldered = new Map([...files].map(([k, v]) => [`housingledger-pack/${k}`, v]));
    expect((await verifyPack(foldered)).ok).toBe(true);
  });

  it('also passes when a hand-unzipped folder is picked, or only loose files', async () => {
    const files = await unzipped();
    const picked = new Map([...files].map(([k, v]) => [`Case folder/${k}`, v]));
    expect((await verifyPack(picked)).ok).toBe(true);
    const loose = new Map([...files].map(([k, v]) => [k.split('/').pop()!, v]));
    expect((await verifyPack(loose)).ok).toBe(true);
  });

  it('warns, but does not fail, when a pack has no anchors', async () => {
    const report = await verifyPack(await unzipped(packInput({ anchors: [], anchorNote: 'none yet' })));
    expect(report.ok).toBe(true);
    expect(report.warnings.join(' ')).toMatch(/no daily anchors: none yet/);
  });
});

describe('HL-008 offline verifier: tampering is caught and named', () => {
  it('one byte of ledger.json changed: fails, names ledger.json and the event', async () => {
    const files = await unzipped();
    const ledger = files.get('technical-proof/ledger.json')!.slice();
    const at = text(ledger).indexOf('Contractor booked');
    ledger[at] = 'c'.charCodeAt(0); // "Contractor" -> "contractor"
    files.set('technical-proof/ledger.json', ledger);

    const report = await verifyPack(files);
    expect(report.ok).toBe(false);
    expect(technical(report).join('\n')).toMatch(/ledger\.json does not match the SHA-256 in manifest\.json/);
    expect(technical(report).join('\n')).toMatch(/breaks at event 4 \(comment_added, 2026-12-17T11:00:00\.000Z\)/);
    expect(report.failures[0]).toBe('The case record (ledger.json) has been changed.');
    expect(report.info.firstBrokenSeq).toBe(4);

    // A forger who also fixes manifest.json is still caught by the chain.
    fixManifest(files, 'technical-proof/ledger.json');
    const again = await verifyPack(files);
    expect(again.ok).toBe(false);
    expect(technical(again)[0]).toMatch(/event 4 .*no longer match its seal/);
    expect(again.failures[0]).toBe('The step dated 2026-12-17 11:00 UTC was changed after it was recorded.');
    // The 18 Dec anchor recorded event 4's original seal, so it disagrees too.
    expect(technical(again)[1]).toMatch(/Anchor technical-proof\/anchors\/2026-12-18\.json: event 4 now hashes to/);
    expect(again.failures).toHaveLength(2);
  });

  it('a byte of ledger.json changed so it is no longer JSON: fails and says so', async () => {
    const files = await unzipped();
    const ledger = files.get('technical-proof/ledger.json')!.slice();
    ledger[0] = 'X'.charCodeAt(0);
    files.set('technical-proof/ledger.json', ledger);
    const report = await verifyPack(files);
    expect(report.ok).toBe(false);
    expect(technical(report).join('\n')).toMatch(/ledger\.json is not valid JSON/);
  });

  it('one byte of the photo changed: fails, names the file and the sealing event', async () => {
    const files = await unzipped();
    const photo = files.get('photos-and-documents/2026-12-14 photo 1.jpg')!.slice();
    photo[100] = photo[100]! ^ 0x01;
    files.set('photos-and-documents/2026-12-14 photo 1.jpg', photo);
    fixManifest(files, 'photos-and-documents/2026-12-14 photo 1.jpg');

    const report = await verifyPack(files);
    expect(report.ok).toBe(false);
    expect(report.failures).toHaveLength(1);
    expect(technical(report)[0]).toMatch(/photos-and-documents\/2026-12-14 photo 1\.jpg does not match the SHA-256 sealed in the ledger at event 1/);
    expect(report.failures[0]).toBe('The photo or document "2026-12-14 photo 1.jpg" has been changed since it was uploaded.');
  });

  it('one byte of an anchor changed: fails and names the anchor', async () => {
    const files = await unzipped();
    const path = 'technical-proof/anchors/2026-12-15.json';
    const anchor = files.get(path)!.slice();
    const doc = text(anchor);
    const at = doc.indexOf('"tailHash": "') + '"tailHash": "'.length;
    anchor[at] = anchor[at] === '0'.charCodeAt(0) ? '1'.charCodeAt(0) : '0'.charCodeAt(0);
    files.set(path, anchor);
    fixManifest(files, path);

    const report = await verifyPack(files);
    expect(report.ok).toBe(false);
    expect(report.failures).toHaveLength(1);
    expect(technical(report)[0]).toMatch(/Anchor technical-proof\/anchors\/2026-12-15\.json: its Merkle root does not recompute/);
    expect(report.failures[0]).toMatch(/daily independent record .*has been changed/);
  });

  it('a whole-chain rewrite (every seal recomputed) is caught by the anchor from before it (HL-009 done-when)', async () => {
    const rewritten = chain(STEPS.map((s, i) => (i === 3 ? { ...s, payload: { findings: 'No mould found' } } : s)));
    // The rewritten pack is internally consistent; only the earlier, outside anchor disagrees.
    const files = await unzipped(
      packInput({
        events: rewritten,
        anchors: [{ anchorDate: '2026-12-18', bytes: anchorBytes({ tailSeq: 4, tailHash: EVENTS[4]!.hash }, '2026-12-18') }],
      }),
    );
    const report = await verifyPack(files);
    expect(report.checks.find((c) => c.name === 'Ledger chain')!.ok).toBe(true);
    expect(report.ok).toBe(false);
    expect(technical(report)[0]).toMatch(/event 4 now hashes to .* but on 2026-12-18 the anchor recorded .*rewritten after that date/);
    expect(report.failures[0]).toMatch(/no longer matches the independent record made on 2026-12-18/);
  });

  it('a removed event is named', async () => {
    const files = await unzipped();
    const ledger = JSON.parse(text(files.get('technical-proof/ledger.json')!));
    ledger.events.splice(2, 1);
    files.set('technical-proof/ledger.json', bytes(JSON.stringify(ledger)));
    fixManifest(files, 'technical-proof/ledger.json');
    const report = await verifyPack(files);
    expect(report.ok).toBe(false);
    expect(technical(report).join('\n')).toMatch(/Entry 2 of the ledger is missing or out of order/);
    expect(report.failures.join('\n')).toMatch(/A step is missing from the case record/);
  });
});

describe('HL-008 verifier JCS matches the backend', () => {
  it('RFC 8785 sample and the ledger implementation agree', async () => {
    const { canonicalize: backend } = await import('../src/ledger/jcs.js');
    const sample = { numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 0.000000000000000000000000001], string: '€$\u000f\nA\'B"\\\\"/', literals: [null, true, false], z: { b: 1, a: -0 }, '\u20ac': 1, '\r': 2 };
    expect(canonicalize(sample)).toBe(backend(sample));
    expect(canonicalize({ a: undefined, b: [undefined] })).toBe(backend({ a: undefined, b: [undefined] }));
  });
});

describe('HL-008 duty table comes from the rule engine', () => {
  it('matches computeDeadlines row for row (statutory only), with done-at times', () => {
    const deadlines = computeDeadlines(AWAAB_PHASE_2_R2_RULE_SET, EVENTS, holidays, new Date(GENERATED_AT));
    const table = buildDutyTable(deadlines);
    const statutory = deadlines.filter((d) => !d.isProductTarget);
    expect(table).toHaveLength(statutory.length);
    for (const row of table) {
      const d = statutory.find((s) => s.rule_id === row.ruleId)!;
      expect(row.dueAt).toBe(d.due_at);
      expect(row.engineStatus).toBe(d.status);
      expect(row.doneAt).toBe(d.completed_at);
    }
    const investigate = table.find((r) => r.ruleId === 'significant_investigate_10wd')!;
    expect(investigate.outcome).toBe('met');
    expect(investigate.doneAt).toBe('2026-12-16T10:00:00.000Z');
    // No summary was sent: missed, and the endeavours outcome is never produced (HL-004 not built).
    const summary = table.find((r) => r.ruleId === 'written_summary_3wd')!;
    expect(summary.outcome).toBe('missed');
    expect(summary.doneAt).toBeUndefined();
    expect(table.some((r) => r.outcome === 'missed_with_endeavours_evidence')).toBe(false);
    expect(ENDEAVOURS_NOTE).toMatch(/HL-004/);
  });

  it('maps every engine status, and leaves product targets out', () => {
    const base = { case_id: CASE, description: 'x', startedBySeq: 0, startedAt: '2026-12-01T00:00:00.000Z' };
    const table = buildDutyTable([
      { ...base, rule_id: 'b', due_at: '2026-12-03T00:00:00.000Z', status: 'breached', isProductTarget: false, completed_at: '2026-12-04T00:00:00.000Z' },
      { ...base, rule_id: 'a', due_at: '2026-12-02T00:00:00.000Z', status: 'met', isProductTarget: false },
      { ...base, rule_id: 'c', due_at: '2026-12-04T00:00:00.000Z', status: 'not_required', isProductTarget: false },
      { ...base, rule_id: 'd', due_at: '2026-12-05T00:00:00.000Z', status: 'open', isProductTarget: false },
      { ...base, rule_id: 't', due_at: '2026-12-01T00:00:00.000Z', status: 'breached', isProductTarget: true },
    ]);
    expect(table.map((r) => [r.ruleId, r.outcome, r.doneAt])).toEqual([
      ['a', 'met', undefined],
      ['b', 'missed', '2026-12-04T00:00:00.000Z'],
      ['c', 'not_required', undefined],
      ['d', 'open', undefined],
    ]);
  });
});

describe('HL-008 anchor selection', () => {
  it('reads dates from keys and ignores other objects', () => {
    expect(anchorDatesFromKeys(ORG, ['anchors/org-1/2026-12-18.json', 'anchors/org-1/2026-12-15.json', 'anchors/org-1/notes.txt', 'anchors/org-2/2026-12-16.json'])).toEqual([
      '2026-12-15',
      '2026-12-18',
    ]);
  });

  it('takes the first one or two anchors after each event plus the latest three, never before opening', () => {
    const days = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10));
    const chosen = selectAnchorDates(days, '2026-11-10', ['2026-11-10', '2026-11-20']);
    expect(chosen).toEqual(['2026-11-10', '2026-11-11', '2026-11-20', '2026-11-21', '2026-12-28', '2026-12-29', '2026-12-30']);
    expect(selectAnchorDates(days, '2027-02-01', ['2027-02-01'])).toEqual([]);
  });

  it('caps the number of anchors, keeping the latest', () => {
    const days = Array.from({ length: 200 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    const chosen = selectAnchorDates(days, days[0]!, days);
    expect(chosen).toHaveLength(MAX_ANCHORS);
    expect(chosen[chosen.length - 1]).toBe(days[days.length - 1]);
  });
});

describe('HL-008 shipped verifier', () => {
  it('verify.html and the bundled copy are built from the current sources', () => {
    const html = buildVerifierHtml() as string;
    expect(readFileSync(new URL('../../verifier/verify.html', import.meta.url), 'utf8')).toBe(html);
    expect(VERIFIER_HTML).toBe(html);
    expect(readFileSync(new URL('../src/evidence-pack/verifier-html.generated.ts', import.meta.url), 'utf8')).toBe(buildVerifierModule(html));
  });

  it('is offline-only: a CSP that blocks all network access, and no fetch or external URL', () => {
    expect(VERIFIER_HTML).toContain("default-src 'none'");
    expect(VERIFIER_HTML).not.toMatch(/https?:\/\//);
    expect(VERIFIER_HTML).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|import\(|<script[^>]+src=/);
    expect(VERIFIER_HTML).toMatch(/LICENCE: TODO/);
  });
});
