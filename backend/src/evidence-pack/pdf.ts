/**
 * HL-008: the evidence pack's PDF, rendered with pdf-lib (pure JS, MIT; no
 * headless browser, per the roadmap's cost guardrail). Pure: same input,
 * same bytes (the PDF's dates are pinned to the pack's `generatedAt`).
 *
 * Page 1 is the duty-by-duty table; then the timeline of every ledger
 * event; then the files and daily anchors in the pack, with their SHA-256.
 * Photos are not embedded in the PDF: they are in the ZIP as the original
 * files, so their bytes can be checked against the ledger (DECISIONS D18).
 *
 * Uses the standard Helvetica fonts, which only cover the WinAnsi character
 * set; any other character is shown as "?" in the PDF. The exact text is
 * always in `ledger.json`.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { CaseEvent } from '../domain/types.js';
import { ENDEAVOURS_NOTE, OUTCOME_LABELS, type DutyRow } from './duty-table.js';

export interface PdfFileLine {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

export interface PdfAnchorLine {
  readonly anchorDate: string;
  readonly merkleRoot: string;
  /** The case's anchored seq in this anchor, if the case is in it. */
  readonly tailSeq?: number;
}

export interface PdfInput {
  readonly caseRef: string;
  readonly caseId: string;
  readonly hazardLabel: string;
  readonly awarenessAt: string | undefined;
  readonly ruleSetVersion: string;
  readonly generatedAt: string;
  readonly chainValid: boolean;
  readonly chainFailure?: string;
  readonly events: readonly CaseEvent[];
  readonly duties: readonly DutyRow[];
  readonly files: readonly PdfFileLine[];
  readonly anchors: readonly PdfAnchorLine[];
  readonly anchorNote: string;
  readonly missingFiles: readonly string[];
}

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 48;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.35, 0.35, 0.4);
const BAD = rgb(0.62, 0.1, 0.1);
const RULE = rgb(0.75, 0.75, 0.78);

const UK_TIME = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

export function ukTime(iso: string | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : UK_TIME.format(d);
}

function humanise(eventType: string): string {
  const s = eventType.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Short "key: value" lines for an event payload. The full payload is in ledger.json. */
export function payloadSummary(payload: Readonly<Record<string, unknown>>): string[] {
  const lines: string[] = [];
  for (const key of Object.keys(payload).sort()) {
    const value = payload[key];
    if (value === undefined) continue;
    let text = typeof value === 'string' ? value : JSON.stringify(value);
    const limit = key === 'summary' ? 600 : 200;
    if (text.length > limit) text = `${text.slice(0, limit)}... (full text in ledger.json)`;
    lines.push(`${key}: ${text}`);
  }
  return lines;
}

class Writer {
  private page!: PDFPage;
  private y = 0;
  private readonly charset: Set<number>;

  constructor(
    private readonly doc: PDFDocument,
    private readonly font: PDFFont,
    private readonly bold: PDFFont,
    private readonly footer: string,
  ) {
    this.charset = new Set(font.getCharacterSet());
    this.newPage();
  }

  get width(): number {
    return A4[0] - MARGIN * 2;
  }

  newPage(): void {
    this.page = this.doc.addPage(A4);
    this.y = A4[1] - MARGIN;
    const n = this.doc.getPageCount();
    this.page.drawText(this.clean(`${this.footer}  |  page ${n}`), { x: MARGIN, y: 24, size: 7.5, font: this.font, color: MUTED });
  }

  ensure(height: number): void {
    if (this.y - height < MARGIN) this.newPage();
  }

  /** Keeps only characters the standard font can draw. */
  clean(text: string): string {
    let out = '';
    for (const ch of text.replace(/[\r\n\t]+/g, ' ')) {
      const code = ch.codePointAt(0)!;
      out += this.charset.has(code) ? ch : code < 0x20 ? ' ' : '?';
    }
    return out;
  }

  wrap(text: string, size: number, width: number, font: PDFFont = this.font): string[] {
    const words = this.clean(text).split(' ');
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      // Break a single over-long word (e.g. a hash) across lines.
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    if (line || lines.length === 0) lines.push(line);
    return lines;
  }

  paragraph(text: string, opts: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; indent?: number; gap?: number } = {}): void {
    const size = opts.size ?? 10;
    const font = opts.bold ? this.bold : this.font;
    const indent = opts.indent ?? 0;
    for (const line of this.wrap(text, size, this.width - indent, font)) {
      this.ensure(size + 3);
      this.page.drawText(line, { x: MARGIN + indent, y: this.y - size, size, font, color: opts.color ?? INK });
      this.y -= size + 3;
    }
    this.y -= opts.gap ?? 4;
  }

  heading(text: string): void {
    this.ensure(40);
    this.y -= 8;
    this.paragraph(text, { size: 13, bold: true, gap: 6 });
  }

  rule(): void {
    this.ensure(6);
    this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: MARGIN + this.width, y: this.y }, thickness: 0.5, color: RULE });
    this.y -= 6;
  }

  /** A table row; each cell wraps within its column. */
  row(cells: readonly string[], widths: readonly number[], opts: { bold?: boolean; size?: number; colors?: readonly (ReturnType<typeof rgb> | undefined)[] } = {}): void {
    const size = opts.size ?? 9;
    const font = opts.bold ? this.bold : this.font;
    const wrapped = cells.map((c, i) => this.wrap(c, size, widths[i]! - 6, font));
    const height = Math.max(...wrapped.map((w) => w.length)) * (size + 2) + 4;
    this.ensure(height);
    let x = MARGIN;
    wrapped.forEach((lines, i) => {
      lines.forEach((line, j) => {
        this.page.drawText(line, { x, y: this.y - size - j * (size + 2), size, font, color: opts.colors?.[i] ?? INK });
      });
      x += widths[i]!;
    });
    this.y -= height;
    this.rule();
  }
}

export async function renderEvidencePdf(input: PdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const generated = new Date(input.generatedAt);
  doc.setTitle(`Evidence pack ${input.caseRef}`);
  doc.setSubject(`HousingLedger evidence pack for case ${input.caseId}`);
  doc.setProducer('HousingLedger');
  doc.setCreator('HousingLedger');
  doc.setCreationDate(generated);
  doc.setModificationDate(generated);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const w = new Writer(doc, font, bold, `HousingLedger evidence pack ${input.caseRef}, generated ${ukTime(input.generatedAt)} UK time`);

  // ---- Page 1: summary and duty table
  w.paragraph('HousingLedger evidence pack', { size: 18, bold: true, gap: 8 });
  w.paragraph(`Case ${input.caseRef}  (${input.caseId})`, { size: 11, bold: true });
  w.paragraph(`Hazard: ${input.hazardLabel}`);
  w.paragraph(`Landlord aware: ${ukTime(input.awarenessAt)} UK time`);
  w.paragraph(`Rule set: ${input.ruleSetVersion}`);
  w.paragraph(`Pack generated: ${ukTime(input.generatedAt)} UK time (${input.generatedAt})`, { gap: 8 });
  if (input.chainValid) {
    const tail = input.events[input.events.length - 1];
    w.paragraph(`Record check at export: intact. ${input.events.length} ledger entries; the last seal is ${tail?.hash ?? '-'}.`, { bold: true });
  } else {
    w.paragraph(`Record check at export: FAILED. ${input.chainFailure ?? ''}`, { bold: true, color: BAD });
  }
  for (const missing of input.missingFiles) w.paragraph(`Missing from this pack: ${missing}`, { color: BAD });

  w.heading('Statutory duties');
  const widths = [w.width * 0.4, w.width * 0.2, w.width * 0.2, w.width * 0.2];
  if (input.duties.length === 0) {
    w.paragraph('No statutory duty applies to this case under its rule set (for example, it was assessed as not significant, or not yet assessed).');
  } else {
    w.row(['Duty', 'Due (UK time)', 'Done at (UK time)', 'Outcome'], widths, { bold: true });
    for (const d of input.duties) {
      const outcome = OUTCOME_LABELS[d.outcome];
      w.row(
        [`${d.duty}${d.needsLegalConfirmation ? ' *' : ''}${d.sourceSection ? ` [s. ${d.sourceSection}]` : ''}`, ukTime(d.dueAt), d.doneAt ? ukTime(d.doneAt) : '-', outcome],
        widths,
        { colors: [undefined, undefined, undefined, d.outcome === 'missed' ? BAD : undefined] },
      );
    }
  }
  w.paragraph('Worked out by the HousingLedger rule engine from the ledger below, at the time the pack was generated. Product targets are not legal deadlines and are not listed.', { size: 8, color: MUTED });
  w.paragraph(ENDEAVOURS_NOTE, { size: 8, color: MUTED });
  if (input.duties.some((d) => d.needsLegalConfirmation)) {
    w.paragraph('* Our reading of this duty still needs legal confirmation.', { size: 8, color: MUTED });
  }

  w.heading('How to check this pack yourself');
  w.paragraph(
    'Open verify.html from this pack in any modern web browser. It works offline and sends nothing anywhere. Choose this ZIP file (or the unzipped folder). ' +
      'It recomputes the seal of every ledger entry, the SHA-256 of every photo and document, and the daily anchors, and names the first thing that does not match.',
    { size: 9 },
  );

  // ---- Timeline
  w.newPage();
  w.paragraph('Timeline', { size: 15, bold: true, gap: 6 });
  w.paragraph('Every entry in the case ledger, oldest first. Times are UK time. Each entry is sealed with SHA-256 over the previous seal and its own contents.', { size: 8, color: MUTED, gap: 8 });
  for (const e of input.events) {
    w.ensure(40);
    w.paragraph(`${e.seq}.  ${ukTime(e.at)}  ${humanise(e.event_type)}  (${e.actor_role})`, { size: 10, bold: true, gap: 1 });
    for (const line of payloadSummary(e.payload)) w.paragraph(line, { size: 8, indent: 14, gap: 0 });
    w.paragraph(`seal: ${e.hash}`, { size: 7, indent: 14, color: MUTED, gap: 2 });
    w.rule();
  }

  // ---- Files and anchors
  w.heading('Files in this pack');
  for (const f of input.files) {
    w.paragraph(`${f.path}  (${f.size} bytes)`, { size: 9, gap: 0 });
    w.paragraph(`SHA-256 ${f.sha256}`, { size: 7, indent: 14, color: MUTED, gap: 3 });
  }
  w.heading('Daily anchors in this pack');
  w.paragraph(input.anchorNote, { size: 8, color: MUTED });
  for (const a of input.anchors) {
    w.paragraph(`${a.anchorDate}: ${a.tailSeq === undefined ? 'case not in this anchor' : `case anchored at entry ${a.tailSeq}`}`, { size: 9, gap: 0 });
    w.paragraph(`Merkle root ${a.merkleRoot}`, { size: 7, indent: 14, color: MUTED, gap: 3 });
  }

  return doc.save({ useObjectStreams: false });
}
