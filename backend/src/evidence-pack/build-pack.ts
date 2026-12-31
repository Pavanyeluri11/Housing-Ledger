/**
 * HL-008: assembles the evidence-pack ZIP. Pure (no AWS): the handler loads
 * the events, files and anchors and passes their bytes in, so this is unit
 * tested directly and the same fixtures drive the offline verifier's tests.
 *
 * ZIP layout (DECISIONS.md D21: readable on top, proof out of sight):
 *   READ-ME-FIRST.txt             five plain lines: what this is and where to look
 *   timeline.pdf                  the readable case history
 *   photos-and-documents/         `<date> photo <n>.<ext>` (original bytes)
 *   technical-proof/
 *     README.txt                  for a technical reader
 *     verify.html                 the offline checker (verifier/), self-contained
 *     manifest.json               every other file with its SHA-256 and size
 *     ledger.json                 every ledger event, exactly as sealed
 *     duties.json                 the duty-by-duty table as data
 *     anchors/<YYYY-MM-DD>.json   the org's daily anchors (HL-009), original bytes
 *
 * `manifest.json` lists every file but itself, by full ZIP path, and keeps
 * each photo's internal `attachmentId` so the checker can match a readable
 * file name to the hash sealed in the ledger. The pack hash recorded in the
 * `evidence_pack_exported` event is the SHA-256 of the whole ZIP.
 */
import { createHash } from 'node:crypto';
import { zipSync, type Zippable } from 'fflate';
import type { CaseEvent } from '../domain/types.js';
import type { DutyRow } from './duty-table.js';
import { ENDEAVOURS_NOTE } from './duty-table.js';
import { renderEvidencePdf, type PdfImage } from './pdf.js';
import { buildCaseHistory, londonDateString, type HistoryFile } from './case-history.js';
import { verifyChain } from '../ledger/hash-chain.js';

export const PACK_SCHEMA_VERSION = 'housingledger-evidence-pack-v2';

export interface PackAttachment {
  readonly attachmentId: string;
  readonly mime: string;
  /** The seq of the `attachment_added` event that sealed this file's hash. */
  readonly addedAtSeq: number | undefined;
  /** Undefined when the file could not be read from storage. */
  readonly bytes: Uint8Array | undefined;
}

export interface PackAnchor {
  readonly anchorDate: string;
  /** The anchor object's bytes exactly as stored. */
  readonly bytes: Uint8Array;
}

export interface PackInput {
  readonly caseId: string;
  readonly caseRef: string;
  readonly orgId: string | undefined;
  readonly hazardLabel: string;
  /** The property's address lines, when the case is linked to a property. */
  readonly addressLines?: readonly string[];
  /** The case's current state (for the plain-English status line). */
  readonly caseState?: string;
  readonly awarenessAt: string | undefined;
  readonly ruleSetVersion: string;
  readonly generatedAt: string;
  readonly holidaySource: string;
  readonly events: readonly CaseEvent[];
  readonly duties: readonly DutyRow[];
  readonly attachments: readonly PackAttachment[];
  readonly anchors: readonly PackAnchor[];
  /** Why the anchors are (or aren't) what they are, for the manifest and PDF. */
  readonly anchorNote: string;
  readonly verifierHtml: string;
  /** Test hook: receives every string the PDF draws. */
  readonly collectPdfText?: string[];
}

export interface ManifestFile {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
  readonly role: 'ledger' | 'duties' | 'pdf' | 'attachment' | 'anchor' | 'verifier' | 'readme';
  readonly attachmentId?: string;
  readonly mime?: string;
  readonly anchorDate?: string;
}

export interface BuiltPack {
  readonly zip: Uint8Array;
  readonly packSha256: string;
  readonly manifestSha256: string;
  readonly manifest: Readonly<Record<string, unknown>> & { readonly files: readonly ManifestFile[] };
  readonly fileName: string;
  readonly chainValid: boolean;
  readonly missingAttachments: readonly string[];
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Only the hashed fields plus the seal, in the order the hash defines them (hash-chain.ts). */
function ledgerEventJson(e: CaseEvent): Record<string, unknown> {
  return {
    case_id: e.case_id,
    seq: e.seq,
    event_type: e.event_type,
    actor_id: e.actor_id,
    actor_role: e.actor_role,
    at: e.at,
    payload: e.payload,
    prev_hash: e.prev_hash,
    hash: e.hash,
  };
}

const PROOF = 'technical-proof';
export const ATTACHMENT_DIR = 'photos-and-documents';

function readMeFirst(input: PackInput): string {
  return [
    `Case history for case ${input.caseRef}, made on ${input.generatedAt.slice(0, 10)}.`,
    'Open timeline.pdf first. It tells the whole story of the case in plain English.',
    input.attachments.length > 0
      ? `The photos and documents sent in with the case are in the folder "${ATTACHMENT_DIR}".`
      : `No photos or documents were added to this case, so there is no "${ATTACHMENT_DIR}" folder.`,
    'You can ignore the folder "technical-proof". It is only for a lawyer or expert who wants to check nothing was changed.',
    '',
  ].join('\n');
}

function technicalReadme(input: PackInput): string {
  return [
    `HousingLedger evidence pack, technical proof: case ${input.caseRef} (${input.caseId})`,
    `Generated ${input.generatedAt}`,
    '',
    'Files in this folder',
    '- verify.html: an offline checker. Open it in a browser (no network needed, nothing is sent anywhere),',
    '  then choose the whole ZIP, or the unzipped top-level folder. Choosing only this folder cannot check the photos.',
    '- manifest.json: SHA-256 and size of every other file in the pack, by path from the ZIP root,',
    '  with the internal attachmentId of each photo or document.',
    '- ledger.json: every entry of the case record exactly as sealed.',
    '  hash = SHA-256( prev_hash as ASCII hex || UTF-8 of RFC 8785 JCS of {case_id, seq, event_type, actor_id, actor_role, at, payload} );',
    '  seq 0 has a prev_hash of 64 zeros.',
    '- duties.json: the duty-by-duty table as data, from the HousingLedger rule engine.',
    '- anchors/: daily records of this organisation\'s case tail hashes, written outside the main database.',
    '  Each has a Merkle root (SHA-256, odd node paired with itself). A rewrite of the chain after an anchor date is detected.',
    '',
    'What the checker verifies: each file against manifest.json; the hash chain; each photo against the SHA-256 sealed',
    'when it was uploaded; each written summary against its contentHash; each anchor\'s Merkle root and the case\'s anchored tail.',
    'verify.html is plain JavaScript you can read. It cannot prove the pack is complete beyond what the ledger and anchors record.',
    '',
    ENDEAVOURS_NOTE,
    '',
  ].join('\n');
}

function attachmentName(kind: 'photo' | 'document', date: string, n: number, ext: string): string {
  return `${date} ${kind} ${n}.${ext}`;
}

export async function buildEvidencePack(input: PackInput): Promise<BuiltPack> {
  const chain = verifyChain(input.events);
  const files: Zippable = {};
  const listed: ManifestFile[] = [];
  const mtime = new Date(input.generatedAt);
  const add = (path: string, bytes: Uint8Array, entry: Omit<ManifestFile, 'path' | 'sha256' | 'size'>, compress: boolean) => {
    files[path] = [bytes, { level: compress ? 6 : 0, mtime }];
    listed.push({ path, sha256: sha256(bytes), size: bytes.length, ...entry });
  };

  const ledgerBytes = utf8(
    `${JSON.stringify(
      {
        schemaVersion: 'housingledger-ledger-v1',
        caseId: input.caseId,
        hashRule: 'hash = SHA-256( prev_hash as ASCII hex || UTF-8 of RFC 8785 JCS of {case_id, seq, event_type, actor_id, actor_role, at, payload} ); seq 0 has prev_hash of 64 zeros',
        events: input.events.map(ledgerEventJson),
      },
      null,
      2,
    )}\n`,
  );
  add(`${PROOF}/ledger.json`, ledgerBytes, { role: 'ledger' }, true);

  add(
    `${PROOF}/duties.json`,
    utf8(`${JSON.stringify({ caseId: input.caseId, ruleSetVersion: input.ruleSetVersion, evaluatedAt: input.generatedAt, holidaySource: input.holidaySource, note: ENDEAVOURS_NOTE, duties: input.duties }, null, 2)}\n`),
    { role: 'duties' },
    true,
  );

  const missingAttachments: string[] = [];
  const historyFiles: HistoryFile[] = [];
  const pdfImages = new Map<string, PdfImage>();
  const sortedAttachments = [...input.attachments].sort((a, b) => (a.addedAtSeq ?? Infinity) - (b.addedAtSeq ?? Infinity) || a.attachmentId.localeCompare(b.attachmentId));
  const counters = { photo: 0, document: 0 };
  for (const a of sortedAttachments) {
    const ext = EXTENSIONS[a.mime] ?? 'bin';
    const kind = a.mime.startsWith('image/') ? 'photo' : 'document';
    const addedAt = a.addedAtSeq === undefined ? undefined : input.events.find((e) => e.seq === a.addedAtSeq)?.at;
    counters[kind]++;
    const name = attachmentName(kind, addedAt ? londonDateString(addedAt) : 'undated', counters[kind], ext);
    const path = `${ATTACHMENT_DIR}/${name}`;
    historyFiles.push({ name, addedAt, kind, addedAtSeq: a.addedAtSeq });
    if (!a.bytes) {
      missingAttachments.push(path);
      continue;
    }
    if (kind === 'photo') pdfImages.set(name, { mime: a.mime, bytes: a.bytes });
    add(path, a.bytes, { role: 'attachment', attachmentId: a.attachmentId, mime: a.mime }, false);
  }

  for (const anchor of [...input.anchors].sort((a, b) => a.anchorDate.localeCompare(b.anchorDate))) {
    add(`${PROOF}/anchors/${anchor.anchorDate}.json`, anchor.bytes, { role: 'anchor', anchorDate: anchor.anchorDate }, true);
  }

  const history = buildCaseHistory({
    caseRef: input.caseRef,
    hazardLabel: input.hazardLabel,
    ...(input.addressLines ? { addressLines: input.addressLines } : {}),
    awarenessAt: input.awarenessAt,
    ...(input.caseState ? { caseState: input.caseState } : {}),
    generatedAt: input.generatedAt,
    chainValid: chain.valid,
    events: input.events,
    duties: input.duties,
    files: historyFiles,
    missingFiles: missingAttachments,
  });
  const pdfBytes = await renderEvidencePdf(history, { caseRef: input.caseRef, generatedAt: input.generatedAt }, input.collectPdfText, pdfImages);
  add('timeline.pdf', pdfBytes, { role: 'pdf' }, false);
  add(`${PROOF}/verify.html`, utf8(input.verifierHtml), { role: 'verifier' }, true);
  add(`${PROOF}/README.txt`, utf8(technicalReadme(input)), { role: 'readme' }, true);
  add('READ-ME-FIRST.txt', utf8(readMeFirst(input)), { role: 'readme' }, true);

  const manifest = {
    schemaVersion: PACK_SCHEMA_VERSION,
    caseId: input.caseId,
    caseRef: input.caseRef,
    ...(input.orgId ? { orgId: input.orgId } : {}),
    generatedAt: input.generatedAt,
    ruleSetVersion: input.ruleSetVersion,
    chainValidAtExport: chain.valid,
    eventCount: input.events.length,
    tailHash: input.events[input.events.length - 1]?.hash ?? null,
    anchors: { count: input.anchors.length, note: input.anchorNote },
    missingAttachments,
    files: listed,
  };
  const manifestBytes = utf8(`${JSON.stringify(manifest, null, 2)}\n`);
  // Readable files first in the archive; the manifest sits in technical-proof/.
  const zip = zipSync({
    'READ-ME-FIRST.txt': files['READ-ME-FIRST.txt']!,
    'timeline.pdf': files['timeline.pdf']!,
    ...files,
    [`${PROOF}/manifest.json`]: [manifestBytes, { level: 6, mtime }],
  });

  return {
    zip,
    packSha256: sha256(zip),
    manifestSha256: sha256(manifestBytes),
    manifest,
    fileName: `housingledger-${input.caseRef}-evidence-pack.zip`,
    chainValid: chain.valid,
    missingAttachments,
  };
}
