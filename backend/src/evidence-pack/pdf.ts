/**
 * HL-008: the evidence pack's `timeline.pdf`, rendered with pdf-lib (pure JS,
 * MIT; no headless browser, per the roadmap's cost guardrail). Pure: same
 * input, same bytes (the PDF's dates are pinned to the pack's `generatedAt`).
 *
 * This is a readable case history for housing officers, tenants and
 * Ombudsman caseworkers. All wording comes from `case-history.ts`; this file
 * only draws it, in the HousingLedger colours (navy and yellow). Order:
 * header and summary, "at a glance" counts, "What the landlord had to do,
 * and by when", "What happened" (a timeline, with photos shown where they
 * were added), "Photos and documents" (a gallery), letters to the tenant,
 * "About this record". No codes or seals appear anywhere in it
 * (DECISIONS.md D21); the technical proof is in the ZIP's `technical-proof/`.
 *
 * JPEG and PNG photos are drawn into the PDF (turned the right way up using
 * the photo's own orientation tag). HEIC photos cannot be drawn by pdf-lib,
 * so they show a note pointing to the original file in the ZIP.
 *
 * Uses the standard Helvetica fonts, which only cover the WinAnsi (Latin-1
 * style) character set; any other character is shown as "?" in the PDF. The
 * exact text is always in `technical-proof/ledger.json`.
 */
import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont, type PDFPage, type PDFImage } from 'pdf-lib';
import type { CaseHistory, HistoryFileRow, StoryEntry, StoryTone } from './case-history.js';
import { ukDateTime } from './case-history.js';

export interface PdfMeta {
  readonly caseRef: string;
  readonly generatedAt: string;
}

/** A photo's bytes, keyed by its file name in the pack. */
export interface PdfImage {
  readonly mime: string;
  readonly bytes: Uint8Array;
}

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 48;
const BOTTOM = 60;

type Colour = ReturnType<typeof rgb>;
const hex = (h: string): Colour => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);

const NAVY = hex('#1B2A4A');
const YELLOW = hex('#FFDD33');
const WHITE = rgb(1, 1, 1);
const INK = hex('#1C1F26');
const MUTED = hex('#5F6573');
const RULE = hex('#D9DCE3');
const TINT = hex('#F4F6FA');
const NAVY_TINT = hex('#E5EAF3');
const YELLOW_TINT = hex('#FFF6CC');
const YELLOW_INK = hex('#6B5300');
const GOOD = hex('#1E7543');
const GOOD_TINT = hex('#E3F3E8');
const BAD = hex('#A61B1B');
const BAD_TINT = hex('#FBE6E6');
const DOT_NORMAL = hex('#8A94A8');

const TONE_COLOUR: Readonly<Record<StoryTone, Colour>> = { start: NAVY, normal: DOT_NORMAL, good: GOOD, bad: BAD };

interface Embedded {
  readonly image: PDFImage;
  /** EXIF orientation, 1 to 8. */
  readonly orientation: number;
}

/** Reads the EXIF orientation tag of a JPEG (1 = upright). Never throws. */
export function jpegOrientation(b: Uint8Array): number {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1]!;
    if (marker === 0xd9 || marker === 0xda) return 1;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    const isExif = marker === 0xe1 && len >= 16 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66 && b[i + 8] === 0 && b[i + 9] === 0;
    if (isExif) {
      const t = i + 10;
      const end = Math.min(b.length, i + 2 + len);
      const le = b[t] === 0x49 && b[t + 1] === 0x49;
      if (!le && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return 1;
      const u16 = (o: number) => (o + 2 > end ? -1 : le ? b[o]! | (b[o + 1]! << 8) : (b[o]! << 8) | b[o + 1]!);
      const u32 = (o: number) =>
        o + 4 > end ? -1 : le ? (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 : ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
      const ifd = u32(t + 4);
      if (ifd < 0) return 1;
      const count = u16(t + ifd);
      if (count < 0) return 1;
      for (let k = 0; k < count; k++) {
        const entry = t + ifd + 2 + k * 12;
        const tag = u16(entry);
        if (tag < 0) return 1;
        if (tag === 0x0112) {
          const v = u16(entry + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

async function embedImage(doc: PDFDocument, img: PdfImage): Promise<Embedded | undefined> {
  try {
    if (img.mime === 'image/jpeg') return { image: await doc.embedJpg(img.bytes), orientation: jpegOrientation(img.bytes) };
    if (img.mime === 'image/png') return { image: await doc.embedPng(img.bytes), orientation: 1 };
  } catch {
    // Not a readable JPEG/PNG: the PDF shows a note instead.
  }
  return undefined;
}

/** An SVG path for a rounded rectangle with its top-left at (0, 0). */
function roundedPath(w: number, h: number, r: number): string {
  const q = Math.max(0, Math.min(r, w / 2, h / 2));
  return `M ${q} 0 H ${w - q} Q ${w} 0 ${w} ${q} V ${h - q} Q ${w} ${h} ${w - q} ${h} H ${q} Q 0 ${h} 0 ${h - q} V ${q} Q 0 0 ${q} 0 Z`;
}

class Writer {
  page!: PDFPage;
  y = 0;
  private readonly charset: Set<number>;
  /** Every string drawn, so a test can check the PDF's wording. */
  readonly drawn: string[] = [];
  /** Called after a page break inside a table, to redraw its header. */
  private onBreak: (() => void) | undefined;

  constructor(
    private readonly doc: PDFDocument,
    readonly font: PDFFont,
    readonly bold: PDFFont,
    private readonly meta: PdfMeta,
  ) {
    this.charset = new Set(font.getCharacterSet());
  }

  get left(): number {
    return MARGIN;
  }

  get width(): number {
    return A4[0] - MARGIN * 2;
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

  text(s: string, x: number, y: number, size: number, opts: { bold?: boolean; color?: Colour } = {}): void {
    const t = this.clean(s);
    if (!t) return;
    this.drawn.push(t);
    this.page.drawText(t, { x, y, size, font: opts.bold ? this.bold : this.font, color: opts.color ?? INK });
  }

  textRight(s: string, right: number, y: number, size: number, opts: { bold?: boolean; color?: Colour } = {}): void {
    const w = (opts.bold ? this.bold : this.font).widthOfTextAtSize(this.clean(s), size);
    this.text(s, right - w, y, size, opts);
  }

  card(x: number, top: number, w: number, h: number, opts: { fill?: Colour; border?: Colour; r?: number } = {}): void {
    this.page.drawSvgPath(roundedPath(w, h, opts.r ?? 6), {
      x,
      y: top,
      ...(opts.fill ? { color: opts.fill } : {}),
      ...(opts.border ? { borderColor: opts.border, borderWidth: 0.75 } : {}),
    });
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

  firstPage(): void {
    this.page = this.doc.addPage(A4);
    this.footer();
    const top = A4[1];
    const band = 92;
    this.page.drawRectangle({ x: 0, y: top - band, width: A4[0], height: band, color: NAVY });
    this.page.drawRectangle({ x: 0, y: top - band - 4, width: A4[0], height: 4, color: YELLOW });
    // The house mark from the logo, in white with its yellow bar.
    const s = 0.62;
    const ox = MARGIN - 5 * s;
    const oy = top - 22;
    for (const d of ['M12 58 V28 L32 11.5 L52 28 V58', 'M12 42 H52', 'M8.75 58 H44']) {
      this.page.drawSvgPath(d, { x: ox, y: oy, scale: s, borderColor: WHITE, borderWidth: 6.5 * s });
    }
    this.page.drawSvgPath('M44 54.75 H61 V61.25 H44 Z', { x: ox, y: oy, scale: s, color: YELLOW });
    this.text('Case history', A4[0] - MARGIN - this.font.widthOfTextAtSize('Case history', 10), top - 40, 10, { color: YELLOW });
    this.text('HousingLedger', MARGIN + 44, top - 52, 19, { bold: true, color: WHITE });
    this.textRight(this.meta.caseRef, A4[0] - MARGIN, top - 60, 16, { bold: true, color: WHITE });
    this.y = top - band - 4 - 30;
  }

  newPage(): void {
    this.page = this.doc.addPage(A4);
    this.footer();
    const top = A4[1];
    this.page.drawRectangle({ x: 0, y: top - 24, width: A4[0], height: 24, color: NAVY });
    this.page.drawRectangle({ x: 0, y: top - 26, width: A4[0], height: 2, color: YELLOW });
    this.text('HousingLedger', MARGIN, top - 16, 9, { bold: true, color: WHITE });
    this.textRight(`Case history  ${this.meta.caseRef}`, A4[0] - MARGIN, top - 16, 8.5, { color: WHITE });
    this.y = top - 26 - 30;
    this.onBreak?.();
  }

  private footer(): void {
    const n = this.doc.getPageCount();
    this.page.drawLine({ start: { x: MARGIN, y: 42 }, end: { x: A4[0] - MARGIN, y: 42 }, thickness: 0.5, color: RULE });
    this.text(`Case ${this.meta.caseRef}  |  made ${ukDateTime(this.meta.generatedAt)} UK time`, MARGIN, 28, 7.5, { color: MUTED });
    this.textRight(`Page ${n}`, A4[0] - MARGIN, 28, 7.5, { color: MUTED });
  }

  ensure(height: number): void {
    if (this.y - height < BOTTOM) this.newPage();
  }

  paragraph(text: string, opts: { size?: number; bold?: boolean; color?: Colour; indent?: number; gap?: number; width?: number } = {}): void {
    const size = opts.size ?? 10;
    const font = opts.bold ? this.bold : this.font;
    const indent = opts.indent ?? 0;
    const lead = size * 1.35;
    for (const line of this.wrap(text, size, (opts.width ?? this.width) - indent, font)) {
      this.ensure(lead);
      this.text(line, MARGIN + indent, this.y - size, size, { ...(opts.bold ? { bold: true } : {}), color: opts.color ?? INK });
      this.y -= lead;
    }
    this.y -= opts.gap ?? 4;
  }

  heading(text: string, opts: { minSpace?: number } = {}): void {
    const lines = this.wrap(text, 15, this.width, this.bold);
    this.ensure(lines.length * 19 + 20 + (opts.minSpace ?? 60));
    this.y -= 10;
    for (const line of lines) {
      this.text(line, MARGIN, this.y - 15, 15, { bold: true, color: NAVY });
      this.y -= 19;
    }
    this.page.drawRectangle({ x: MARGIN, y: this.y - 4, width: 30, height: 3, color: YELLOW });
    this.y -= 16;
  }

  /** A card of label/value pairs, two to a row when they fit. */
  summaryCard(rows: readonly (readonly [string, string])[]): void {
    const pad = 14;
    const gapX = 18;
    const inner = this.width - pad * 2;
    const half = (inner - gapX) / 2;
    type Cell = { label: string; lines: string[] };
    const layout: Cell[][] = [];
    let pending: Cell | undefined;
    for (const [label, value] of rows) {
      const short = this.wrap(value, 10.5, half, this.bold);
      if (short.length > 1) {
        if (pending) layout.push([pending]);
        pending = undefined;
        layout.push([{ label, lines: this.wrap(value, 10.5, inner, this.bold) }]);
      } else if (pending) {
        layout.push([pending, { label, lines: short }]);
        pending = undefined;
      } else pending = { label, lines: short };
    }
    if (pending) layout.push([pending]);
    const rowH = (r: Cell[]) => 12 + Math.max(...r.map((c) => c.lines.length)) * 14 + 10;
    const height = layout.reduce((n, r) => n + rowH(r), 0) + pad * 2 - 10;
    this.ensure(height);
    this.card(MARGIN, this.y, this.width, height, { fill: TINT, border: RULE });
    let y = this.y - pad;
    for (const r of layout) {
      r.forEach((c, i) => {
        const x = MARGIN + pad + i * (half + gapX);
        this.text(c.label, x, y - 8, 8, { color: MUTED });
        c.lines.forEach((l, j) => this.text(l, x, y - 12 - 10.5 - j * 14, 10.5, { bold: true }));
      });
      y -= rowH(r);
    }
    this.y -= height + 14;
  }

  tiles(items: readonly { value: number; label: string; colour: Colour; fill: Colour }[]): void {
    const gap = 10;
    const w = (this.width - gap * (items.length - 1)) / items.length;
    const h = 58;
    this.ensure(h + 10);
    items.forEach((t, i) => {
      const x = MARGIN + i * (w + gap);
      this.card(x, this.y, w, h, { fill: t.fill });
      this.text(String(t.value), x + 12, this.y - 30, 22, { bold: true, color: t.colour });
      this.wrap(t.label, 8.5, w - 24).forEach((l, j) => this.text(l, x + 12, this.y - 45 - j * 10, 8.5, { color: INK }));
    });
    this.y -= h + 16;
  }

  /** A tinted box with a coloured bar down its left side. */
  callout(lines: readonly string[], opts: { fill: Colour; accent: Colour; color?: Colour; bold?: boolean; bullets?: boolean; size?: number; title?: string }): void {
    const size = opts.size ?? 10;
    const pad = 12;
    const indent = opts.bullets ? 12 : 0;
    const wrapped = lines.map((l) => this.wrap(l, size, this.width - pad * 2 - 6 - indent, opts.bold ? this.bold : this.font));
    const lead = size * 1.4;
    const titleH = opts.title ? 18 : 0;
    const height = titleH + wrapped.reduce((n, w) => n + w.length * lead + 4, 0) + pad * 2 - 4;
    this.ensure(height);
    this.card(MARGIN, this.y, this.width, height, { fill: opts.fill, r: 4 });
    this.page.drawRectangle({ x: MARGIN, y: this.y - height, width: 4, height, color: opts.accent });
    let y = this.y - pad;
    const x = MARGIN + pad + 6;
    if (opts.title) {
      this.text(opts.title, x, y - 11, 11, { bold: true, color: NAVY });
      y -= titleH;
    }
    for (const w of wrapped) {
      if (opts.bullets) this.page.drawCircle({ x: x + 3, y: y - size * 0.62, size: 2, color: NAVY });
      w.forEach((l, j) => this.text(l, x + indent, y - size - j * lead, size, { ...(opts.bold ? { bold: true } : {}), color: opts.color ?? INK }));
      y -= w.length * lead + 4;
    }
    this.y -= height + 10;
  }

  /** A table with a navy header row and light stripes. */
  table(headers: readonly string[], rows: readonly { cells: readonly string[]; pill?: { index: number; fill: Colour; color: Colour } }[], fractions: readonly number[]): void {
    const widths = fractions.map((f) => f * this.width);
    const size = 9;
    const lead = 11.5;
    const drawHeader = () => {
      const h = 22;
      this.card(MARGIN, this.y, this.width, h, { fill: NAVY, r: 4 });
      let x = MARGIN;
      headers.forEach((t, i) => {
        this.text(t, x + 8, this.y - 14.5, 8.5, { bold: true, color: WHITE });
        x += widths[i]!;
      });
      this.y -= h;
    };
    this.ensure(22 + 30);
    drawHeader();
    this.onBreak = drawHeader;
    rows.forEach((r, ri) => {
      const wrapped = r.cells.map((c, i) => this.wrap(c, size, widths[i]! - 16, r.pill?.index === i ? this.bold : this.font));
      const h = Math.max(...wrapped.map((w) => w.length)) * lead + 14;
      this.ensure(h);
      if (ri % 2 === 1) this.page.drawRectangle({ x: MARGIN, y: this.y - h, width: this.width, height: h, color: TINT });
      let x = MARGIN;
      wrapped.forEach((lines, i) => {
        const pill = r.pill?.index === i ? r.pill : undefined;
        if (pill && lines.length === 1) {
          const tw = this.bold.widthOfTextAtSize(lines[0]!, 8.5);
          this.card(x + 6, this.y - 6, tw + 12, 15, { fill: pill.fill, r: 7.5 });
          this.text(lines[0]!, x + 12, this.y - 16.5, 8.5, { bold: true, color: pill.color });
        } else {
          lines.forEach((line, j) =>
            this.text(line, x + 8, this.y - 7 - size - j * lead, size, { ...(pill ? { bold: true, color: pill.color } : { color: i === 1 ? MUTED : INK }) }),
          );
        }
        x += widths[i]!;
      });
      this.y -= h;
      this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: MARGIN + this.width, y: this.y }, thickness: 0.4, color: RULE });
    });
    this.onBreak = undefined;
    this.y -= 12;
  }

  /** Draws a photo fitted inside a box, the right way up. Returns its drawn height. */
  photo(e: Embedded, x: number, top: number, maxW: number, maxH: number, centre = true): number {
    const sideways = e.orientation >= 5;
    const dw = sideways ? e.image.height : e.image.width;
    const dh = sideways ? e.image.width : e.image.height;
    const s = Math.min(maxW / dw, maxH / dh);
    const bw = dw * s;
    const bh = dh * s;
    const bx = centre ? x + (maxW - bw) / 2 : x;
    const by = top - bh;
    switch (e.orientation) {
      case 6:
      case 7:
        this.page.drawImage(e.image, { x: bx, y: by + bh, width: bh, height: bw, rotate: degrees(-90) });
        break;
      case 5:
      case 8:
        this.page.drawImage(e.image, { x: bx + bw, y: by, width: bh, height: bw, rotate: degrees(90) });
        break;
      case 3:
      case 4:
        this.page.drawImage(e.image, { x: bx + bw, y: by + bh, width: bw, height: bh, rotate: degrees(180) });
        break;
      default:
        this.page.drawImage(e.image, { x: bx, y: by, width: bw, height: bh });
    }
    this.page.drawRectangle({ x: bx, y: by, width: bw, height: bh, borderColor: RULE, borderWidth: 0.75 });
    return bh;
  }

  timeline(story: readonly StoryEntry[], images: ReadonlyMap<string, Embedded | undefined>): void {
    const dateW = 84;
    const railX = MARGIN + dateW + 10;
    const x = railX + 16;
    const w = MARGIN + this.width - x;
    const size = 10;
    const lead = 13.5;
    const thumbW = 170;
    const thumbH = 120;
    story.forEach((s, i) => {
      const lines = this.wrap(s.text, size, w);
      const img = s.fileName ? images.get(s.fileName) : undefined;
      const fileH = s.fileName ? (img ? thumbH + 6 : 0) + 14 : 0;
      const h = 20 + lines.length * lead + fileH + 14;
      this.ensure(h);
      const top = this.y;
      if (i < story.length - 1) this.page.drawLine({ start: { x: railX, y: top - 7 }, end: { x: railX, y: top - h - 7 }, thickness: 1.5, color: RULE });
      this.page.drawCircle({ x: railX, y: top - 7, size: 5, color: TONE_COLOUR[s.tone], borderColor: WHITE, borderWidth: 1.5 });
      this.textRight(s.date, railX - 12, top - 10, 9.5, { bold: true, color: NAVY });
      if (s.time) this.textRight(s.time, railX - 12, top - 22, 8.5, { color: MUTED });

      const tag = s.who === 'Tenant' ? { fill: YELLOW_TINT, color: YELLOW_INK } : s.who === 'Landlord' ? { fill: NAVY_TINT, color: NAVY } : { fill: TINT, color: MUTED };
      const tw = this.bold.widthOfTextAtSize(this.clean(s.who), 7.5);
      this.card(x, top - 1, tw + 12, 13, { fill: tag.fill, r: 6.5 });
      this.text(s.who, x + 6, top - 10.5, 7.5, { bold: true, color: tag.color });
      let y = top - 20;
      for (const line of lines) {
        this.text(line, x, y - size, size, { color: s.tone === 'bad' ? BAD : INK });
        y -= lead;
      }
      if (s.fileName) {
        if (img) {
          y -= 4;
          this.photo(img, x, y, thumbW, thumbH, false);
          y -= thumbH + 2;
        }
        this.text(img ? s.fileName : `${s.fileName} (open it from the photos-and-documents folder)`, x, y - 9, 8, { color: MUTED });
      }
      this.y = top - h;
    });
    this.y -= 6;
  }

  gallery(files: readonly HistoryFileRow[], images: ReadonlyMap<string, Embedded | undefined>, missing: ReadonlySet<string>): void {
    const gap = 16;
    const cellW = (this.width - gap) / 2;
    const boxH = 180;
    for (let i = 0; i < files.length; i += 2) {
      const pair = files.slice(i, i + 2);
      const captions = pair.map((f) => ({
        name: this.wrap(f.name, 9, cellW, this.bold),
        meta: this.wrap(`Added ${f.added}${f.addedBy ? ` by ${f.addedBy}` : ''}`, 8, cellW),
      }));
      const capH = Math.max(...captions.map((c) => c.name.length * 11 + c.meta.length * 10));
      const h = boxH + 8 + capH + 14;
      this.ensure(h);
      pair.forEach((f, j) => {
        const x = MARGIN + j * (cellW + gap);
        const img = images.get(f.name);
        this.card(x, this.y, cellW, boxH, { fill: TINT, border: RULE, r: 6 });
        if (img) this.photo(img, x + 8, this.y - 8, cellW - 16, boxH - 16);
        else {
          const note = missing.has(f.name)
            ? 'This file could not be included in this download.'
            : 'This photo cannot be shown here. Open it from the photos-and-documents folder.';
          this.wrap(note, 9, cellW - 40).forEach((l, k) => this.text(l, x + 20, this.y - boxH / 2 + 6 - k * 12, 9, { color: missing.has(f.name) ? BAD : MUTED }));
        }
        let y = this.y - boxH - 8;
        for (const l of captions[j]!.name) {
          this.text(l, x, y - 9, 9, { bold: true });
          y -= 11;
        }
        for (const l of captions[j]!.meta) {
          this.text(l, x, y - 8, 8, { color: MUTED });
          y -= 10;
        }
      });
      this.y -= h;
    }
  }

  /** The letter as sent, with a grey line down its left side. */
  quote(lines: readonly string[]): void {
    const size = 9.5;
    const lead = 13;
    for (const raw of lines) {
      const wrapped = raw.trim() === '' ? [''] : this.wrap(raw, size, this.width - 18);
      for (const line of wrapped) {
        this.ensure(lead);
        this.page.drawRectangle({ x: MARGIN, y: this.y - lead, width: 2, height: lead, color: RULE });
        if (line) this.text(line, MARGIN + 14, this.y - size - 1, size);
        this.y -= raw.trim() === '' ? lead * 0.6 : lead;
      }
    }
    this.y -= 8;
  }
}

/**
 * Renders the PDF. `collectText`, if given, receives every string drawn (used
 * by the wording test). `images` holds the photos to draw, by file name.
 */
export async function renderEvidencePdf(
  history: CaseHistory,
  meta: PdfMeta,
  collectText?: string[],
  images: ReadonlyMap<string, PdfImage> = new Map(),
): Promise<Uint8Array> {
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
  const embedded = new Map<string, Embedded | undefined>();
  for (const [name, img] of [...images].sort(([a], [b]) => a.localeCompare(b))) embedded.set(name, await embedImage(doc, img));

  const w = new Writer(doc, font, bold, meta);
  w.firstPage();

  const problem = history.summary.find(([label]) => label === 'Problem')?.[1];
  w.paragraph(problem ?? 'Repair case', { size: 22, bold: true, color: NAVY, gap: 2 });
  w.paragraph('A plain record of this repair case: what was reported, what the landlord did, and when.', { size: 10, color: MUTED, gap: 12 });
  w.summaryCard(history.summary.filter(([label]) => label !== 'Problem' || !problem));
  if (history.warnings.length > 0) w.callout(history.warnings, { fill: BAD_TINT, accent: BAD, color: BAD, bold: true });

  const g = history.glance;
  w.tiles([
    { value: g.done, label: 'Done in time', colour: GOOD, fill: GOOD_TINT },
    { value: g.late, label: 'Late or not done', colour: g.late > 0 ? BAD : MUTED, fill: g.late > 0 ? BAD_TINT : TINT },
    { value: g.open, label: 'Not due yet', colour: NAVY, fill: NAVY_TINT },
    { value: g.photos, label: g.documents > 0 ? `Photos (and ${g.documents} document${g.documents === 1 ? '' : 's'})` : 'Photos added', colour: NAVY, fill: YELLOW_TINT },
  ]);

  w.heading('What the landlord had to do, and by when');
  if (history.duties.length === 0) {
    w.paragraph('No time limits apply to this case at the moment. For example, the landlord has not yet decided how serious it is, or it is being handled as a normal repair.');
  } else {
    w.table(
      ['What they had to do', 'Time allowed', 'Due by', 'Done on', 'Result'],
      history.duties.map((d) => ({
        cells: [d.duty, d.allowed, d.due, d.done, d.outcome],
        pill: {
          index: 4,
          fill: d.missed ? BAD_TINT : d.outcome === 'Done in time' ? GOOD_TINT : NAVY_TINT,
          color: d.missed ? BAD : d.outcome === 'Done in time' ? GOOD : NAVY,
        },
      })),
      [0.31, 0.22, 0.14, 0.14, 0.19],
    );
  }
  for (const note of history.dutyNotes) w.paragraph(note, { size: 8.5, color: MUTED, gap: 5 });

  w.newPage();
  w.paragraph('What happened', { size: 18, bold: true, color: NAVY, gap: 2 });
  w.paragraph('Every step on this case, oldest first. All times are UK time.', { size: 9, color: MUTED, gap: 14 });
  if (history.story.length === 0) w.paragraph('Nothing has been recorded yet.');
  else w.timeline(history.story, embedded);

  w.heading('Photos and documents', { minSpace: history.files.length > 0 ? 220 : 40 });
  if (history.files.length === 0) w.paragraph('No photos or documents were added to this case.');
  else {
    w.paragraph('The original files are in the "photos-and-documents" folder of this download.', { size: 9, color: MUTED, gap: 10 });
    const missing = new Set(history.missing);
    const photos = history.files.filter((f) => f.kind === 'photo');
    const documents = history.files.filter((f) => f.kind !== 'photo');
    if (photos.length > 0) w.gallery(photos, embedded, missing);
    if (documents.length > 0) {
      w.table(
        ['Document', 'Added on'],
        documents.map((f) => ({ cells: [missing.has(f.name) ? `${f.name} (could not be included)` : f.name, f.added] })),
        [0.7, 0.3],
      );
    }
  }

  for (const letter of history.letters) {
    w.newPage();
    w.paragraph(letter.heading, { size: 16, bold: true, color: NAVY, gap: 10 });
    w.callout(letter.inShort, { fill: YELLOW_TINT, accent: YELLOW, bullets: true, title: 'In short' });
    w.paragraph('The full letter, as the tenant received it', { size: 11, bold: true, color: NAVY, gap: 6 });
    w.quote(letter.lines);
  }

  w.heading('About this record', { minSpace: 90 });
  w.callout(history.about, { fill: TINT, accent: NAVY });

  if (collectText) collectText.push(...w.drawn);
  return doc.save({ useObjectStreams: false });
}
