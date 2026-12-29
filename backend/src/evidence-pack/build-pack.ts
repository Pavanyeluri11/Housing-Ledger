/**
 * HL-008: assembles the evidence-pack ZIP. Pure (no AWS): the handler loads
 * the events, files and anchors and passes their bytes in, so this is unit
 * tested directly and the same fixtures drive the offline verifier's tests.
 *
 * ZIP layout (flat, no top folder):
 *   README.txt                what the pack is and how to check it
 *   verify.html               the offline verifier (verifier/), self-contained
 *   manifest.json             every other file with its SHA-256 and size
 *   ledger.json               every ledger event, exactly as sealed
 *   duties.json               the duty-by-duty table (from computeDeadlines)
 *   timeline.pdf              duty table, timeline, file and anchor list
 *   attachments/<seq>-<attachmentId>.<ext>   photos and documents, original bytes
 *   anchors/<YYYY-MM-DD>.json the org's daily anchors (HL-009), original bytes
 *
 * `manifest.json` lists every file but itself. The pack hash recorded in the
 * `evidence_pack_exported` event is the SHA-256 of the whole ZIP.
 */
import { createHash } from 'node:crypto';
import { zipSync, type Zippable } from 'fflate';
import type { CaseEvent } from '../domain/types.js';
import type { DutyRow } from './duty-table.js';
import { ENDEAVOURS_NOTE } from './duty-table.js';
import { renderEvidencePdf, type PdfAnchorLine } from './pdf.js';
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

function readme(input: PackInput): string {
  return [
    `HousingLedger evidence pack: case ${input.caseRef} (${input.caseId})`,
    `Generated ${input.generatedAt}`,
    '',
    'What is in this pack',
    '- timeline.pdf: the duty-by-duty summary, the full timeline, and the list of files.',
    '- ledger.json: every entry in the case record, exactly as sealed when it was written.',
    '- duties.json: the duty-by-duty table as data.',
    '- attachments/: the photos and documents, as originally uploaded.',
    '- anchors/: daily records of this organisation\'s case seals, kept outside the main database.',
    '- manifest.json: the SHA-256 of every file above.',
    '- verify.html: a checker you can run yourself.',
    '',
    'How to check it',
    'Open verify.html in a web browser (it works with no internet connection and sends nothing anywhere),',
    'then choose this ZIP file. It recomputes every seal and file hash itself and says which entry or file,',
    'if any, no longer matches. You do not have to trust HousingLedger to run it: verify.html is plain',
    'JavaScript you can read, and the method is described at the top of its source.',
    '',
    'The duty table is worked out from the ledger by the HousingLedger rule engine at the time shown above.',
    ENDEAVOURS_NOTE,
    '',
  ].join('\n');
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
  add('ledger.json', ledgerBytes, { role: 'ledger' }, true);

  add(
    'duties.json',
    utf8(`${JSON.stringify({ caseId: input.caseId, ruleSetVersion: input.ruleSetVersion, evaluatedAt: input.generatedAt, holidaySource: input.holidaySource, note: ENDEAVOURS_NOTE, duties: input.duties }, null, 2)}\n`),
    { role: 'duties' },
    true,
  );

  const missingAttachments: string[] = [];
  const attachmentLines: { path: string; sha256: string; size: number }[] = [];
  const sortedAttachments = [...input.attachments].sort((a, b) => (a.addedAtSeq ?? Infinity) - (b.addedAtSeq ?? Infinity) || a.attachmentId.localeCompare(b.attachmentId));
  for (const a of sortedAttachments) {
    const ext = EXTENSIONS[a.mime] ?? 'bin';
    const path = `attachments/${a.addedAtSeq ?? 'x'}-${a.attachmentId}.${ext}`;
    if (!a.bytes) {
      missingAttachments.push(path);
      continue;
    }
    add(path, a.bytes, { role: 'attachment', attachmentId: a.attachmentId, mime: a.mime }, false);
    attachmentLines.push(listed[listed.length - 1]!);
  }

  const anchorLines: PdfAnchorLine[] = [];
  for (const anchor of [...input.anchors].sort((a, b) => a.anchorDate.localeCompare(b.anchorDate))) {
    add(`anchors/${anchor.anchorDate}.json`, anchor.bytes, { role: 'anchor', anchorDate: anchor.anchorDate }, true);
    let merkleRoot = '(unreadable)';
    let tailSeq: number | undefined;
    try {
      const doc = JSON.parse(new TextDecoder().decode(anchor.bytes)) as { merkleRoot?: string; cases?: { caseId: string; tailSeq: number }[] };
      merkleRoot = String(doc.merkleRoot);
      tailSeq = doc.cases?.find((c) => c.caseId === input.caseId)?.tailSeq;
    } catch {
      // The verifier reports it; the PDF just says it couldn't be read.
    }
    anchorLines.push({ anchorDate: anchor.anchorDate, merkleRoot, ...(tailSeq !== undefined ? { tailSeq } : {}) });
  }

  const pdfBytes = await renderEvidencePdf({
    caseRef: input.caseRef,
    caseId: input.caseId,
    hazardLabel: input.hazardLabel,
    awarenessAt: input.awarenessAt,
    ruleSetVersion: input.ruleSetVersion,
    generatedAt: input.generatedAt,
    chainValid: chain.valid,
    ...(chain.valid ? {} : { chainFailure: `Entry ${chain.firstBrokenSeq}: ${chain.reason}.` }),
    events: input.events,
    duties: input.duties,
    files: [listed[0]!, listed[1]!, ...attachmentLines],
    anchors: anchorLines,
    anchorNote: input.anchorNote,
    missingFiles: missingAttachments,
  });
  add('timeline.pdf', pdfBytes, { role: 'pdf' }, false);
  add('verify.html', utf8(input.verifierHtml), { role: 'verifier' }, true);
  add('README.txt', utf8(readme(input)), { role: 'readme' }, true);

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
  // Manifest first in the archive, so a reader sees it straight away.
  const zip = zipSync({ 'manifest.json': [manifestBytes, { level: 6, mtime }], ...files });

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
