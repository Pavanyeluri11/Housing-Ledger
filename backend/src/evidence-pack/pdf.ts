/**
 * HL-008: the evidence pack's `timeline.pdf`, rendered with pdf-lib (pure JS,
 * MIT; no headless browser, per the roadmap's cost guardrail). Pure: same
 * input, same bytes (the PDF's dates are pinned to the pack's `generatedAt`).
 *
 * This is a readable case history for housing officers, tenants and
 * Ombudsman caseworkers. All wording comes from `case-history.ts`; this file
 * only draws it. Order: summary box, "What the landlord had to do, and by
 * when", "What happened", photos and documents, letters to the tenant,
 * "About this record". No codes or seals appear anywhere in it
 * (DECISIONS.md D21); the technical proof is in the ZIP's `technical-proof/`.
 * Photos are not embedded: they are in the ZIP as the original files.
 *
 * Uses the standard Helvetica fonts, which only cover the WinAnsi (Latin-1
 * style) character set; any other character is shown as "?" in the PDF. The
 * exact text is always in `technical-proof/ledger.json`.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { CaseHistory } from './case-history.js';
import { ukDateTime } from './case-history.js';

export interface PdfMeta {
  readonly caseRef: string;
  readonly generatedAt: string;
}

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 48;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.35, 0.35, 0.4);
const BAD = rgb(0.62, 0.1, 0.1);
const RULE = rgb(0.75, 0.75, 0.78);
const BOX = rgb(0.95, 0.96, 0.97);

type Colour = ReturnType<typeof rgb>;

class Writer {
  private page!: PDFPage;
  private y = 0;
  private readonly charset: Set<number>;
  /** Every string drawn, so a test can check the PDF's wording. */
  readonly drawn: string[] = [];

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

  private draw(text: string, opts: { x: number; y: number; size: number; font: PDFFont; color: Colour }): void {
    this.drawn.push(text);
    this.page.drawText(text, opts);
  }

  newPage(): void {
    this.page = this.doc.addPage(A4);
    this.y = A4[1] - MARGIN;
    const n = this.doc.getPageCount();
    this.draw(this.clean(`${this.footer}  |  page ${n}`), { x: MARGIN, y: 24, size: 7.5, font: this.font, color: MUTED });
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

  paragraph(text: string, opts: { size?: number; bold?: boolean; color?: Colour; indent?: number; gap?: number } = {}): void {
    const size = opts.size ?? 10;
    const font = opts.bold ? this.bold : this.font;
    const indent = opts.indent ?? 0;
    for (const line of this.wrap(text, size, this.width - indent, font)) {
      this.ensure(size + 3);
      this.draw(line, { x: MARGIN + indent, y: this.y - size, size, font, color: opts.color ?? INK });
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
  row(cells: readonly string[], widths: readonly number[], opts: { bold?: boolean; size?: number; colors?: readonly (Colour | undefined)[] } = {}): void {
    const size = opts.size ?? 9;
    const font = opts.bold ? this.bold : this.font;
    const wrapped = cells.map((c, i) => this.wrap(c, size, widths[i]! - 6, font));
    const height = Math.max(...wrapped.map((w) => w.length)) * (size + 2) + 4;
    this.ensure(height);
    let x = MARGIN;
    wrapped.forEach((lines, i) => {
      lines.forEach((line, j) => {
        this.draw(line, { x, y: this.y - size - j * (size + 2), size, font, color: opts.colors?.[i] ?? INK });
      });
      x += widths[i]!;
    });
    this.y -= height;
    this.rule();
  }

  /** A shaded box of "label: value" lines. */
  box(rows: readonly (readonly [string, string])[]): void {
    const size = 10;
    const labelW = 150;
    const lines = rows.map(([label, value]) => ({ label, value: this.wrap(value, size, this.width - labelW - 20) }));
    const height = lines.reduce((n, l) => n + l.value.length * (size + 3), 0) + 16;
    this.ensure(height);
    this.page.drawRectangle({ x: MARGIN, y: this.y - height, width: this.width, height, color: BOX, borderColor: RULE, borderWidth: 0.5 });
    let y = this.y - 10;
    for (const l of lines) {
      this.draw(this.clean(l.label), { x: MARGIN + 10, y: y - size, size, font: this.bold, color: INK });
      l.value.forEach((v, j) => this.draw(v, { x: MARGIN + 10 + labelW, y: y - size - j * (size + 3), size, font: this.font, color: INK }));
      y -= l.value.length * (size + 3);
    }
    this.y -= height + 8;
  }
}

/** Renders the PDF. `collectText`, if given, receives every string drawn (used by the wording test). */
export async function renderEvidencePdf(history: CaseHistory, meta: PdfMeta, collectText?: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const generated = new Date(meta.generatedAt);
  doc.setTitle(`Case history ${meta.caseRef}`);
  doc.setSubject(`Case history for ${meta.caseRef}`);
  doc.setProducer('HousingLedger');
  doc.setCreator('HousingLedger');
  doc.setCreationDate(generated);
  doc.setModificationDate(generated);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const w = new Writer(doc, font, bold, `Case ${meta.caseRef}  |  prepared ${ukDateTime(meta.generatedAt)} UK time`);

  w.paragraph('Case history', { size: 20, bold: true, gap: 4 });
  w.paragraph('A plain record of this repair case: what was reported, what the landlord did, and when.', { size: 10, color: MUTED, gap: 10 });
  w.box(history.summary);
  for (const warning of history.warnings) w.paragraph(warning, { bold: true, color: BAD });

  w.heading('What the landlord had to do, and by when');
  const widths = [w.width * 0.33, w.width * 0.21, w.width * 0.14, w.width * 0.14, w.width * 0.18];
  if (history.duties.length === 0) {
    w.paragraph('No time limits apply to this case at the moment. For example, the landlord has not yet decided how serious it is, or it is being handled as a normal repair.');
  } else {
    w.row(['What they had to do', 'Time allowed', 'Due by', 'Done on', 'Result'], widths, { bold: true });
    for (const d of history.duties) {
      w.row([d.duty, d.allowed, d.due, d.done, d.outcome], widths, { colors: [undefined, MUTED, undefined, undefined, d.missed ? BAD : undefined] });
    }
  }
  for (const note of history.dutyNotes) w.paragraph(note, { size: 8.5, color: MUTED });

  w.newPage();
  w.paragraph('What happened', { size: 15, bold: true, gap: 4 });
  w.paragraph('Oldest first. All times are UK time.', { size: 8.5, color: MUTED, gap: 8 });
  if (history.story.length === 0) w.paragraph('Nothing has been recorded yet.');
  for (const s of history.story) {
    w.paragraph(s.when, { size: 9, bold: true, gap: 1 });
    w.paragraph(s.text, { size: 10, indent: 10, gap: 7 });
  }

  w.heading('Photos and documents');
  if (history.files.length === 0) w.paragraph('No photos or documents were added to this case.');
  else {
    w.paragraph('The files themselves are in the "photos-and-documents" folder of this download.', { size: 9, color: MUTED });
    const fw = [w.width * 0.7, w.width * 0.3];
    w.row(['File name', 'Added on'], fw, { bold: true });
    for (const f of history.files) w.row([f.name, f.added], fw);
  }
  for (const m of history.missing) w.paragraph(`This file could not be included: ${m}`, { color: BAD });

  for (const letter of history.letters) {
    w.newPage();
    w.paragraph(letter.heading, { size: 15, bold: true, gap: 8 });
    w.paragraph('In short', { size: 11, bold: true, gap: 3 });
    for (const line of letter.inShort) w.paragraph(`- ${line}`, { size: 10, gap: 3 });
    w.paragraph('The full letter, as the tenant received it', { size: 11, bold: true, gap: 4 });
    for (const line of letter.lines) w.paragraph(line, { size: 9, gap: 1 });
  }

  w.heading('About this record');
  for (const line of history.about) w.paragraph(line, { size: 10, gap: 6 });

  if (collectText) collectText.push(...w.drawn);
  return doc.save({ useObjectStreams: false });
}
