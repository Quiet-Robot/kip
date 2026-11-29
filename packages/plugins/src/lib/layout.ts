// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Turns simple text (headings with #, bullets with -, tables with |) into
// blocks, and lays blocks out on PDF pages. Used for new documents and invoices.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "bullet"; text: string; numbered?: number }
  | { kind: "table"; rows: string[][] };

/** Reads the simple format the AI model writes: "# Title", "## Section", "- item", "1. step", "| a | b |", and plain paragraphs. */
export function parseBlocks(src: string): Block[] {
  const out: Block[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => { if (para.length) out.push({ kind: "paragraph", text: para.join(" ") }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    let m: RegExpMatchArray | null;
    if (!line) { flush(); continue; }
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { flush(); out.push({ kind: "heading", level: m[1].length as 1 | 2 | 3, text: m[2] }); continue; }
    if ((m = line.match(/^[-*•]\s+(.*)$/))) { flush(); out.push({ kind: "bullet", text: m[1] }); continue; }
    if ((m = line.match(/^(\d+)[.)]\s+(.*)$/))) { flush(); out.push({ kind: "bullet", text: m[2], numbered: Number(m[1]) }); continue; }
    if (line.startsWith("|")) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      i--;
      out.push({ kind: "table", rows });
      continue;
    }
    para.push(line);
  }
  flush();
  return out;
}

/** Splits "**bold** text" into runs. */
export function runs(text: string): { text: string; bold: boolean }[] {
  return text.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((t) => (t.startsWith("**") && t.endsWith("**") ? { text: t.slice(2, -2), bold: true } : { text: t, bold: false }));
}

const plainText = (s: string) => s.replace(/\*\*([^*]+)\*\*/g, "$1");

/** The built-in PDF fonts only know Western characters; anything else becomes "?" instead of failing. */
function encodable(font: PDFFont, s: string): string {
  const swaps: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "...", " ": " ", "\t": "    " };
  let out = "";
  for (const ch of s) {
    const c = swaps[ch] ?? ch;
    try { font.encodeText(c); out += c; } catch { out += "?"; }
  }
  return out;
}

/** A plain US Letter PDF that grows page by page. */
export class PdfWriter {
  doc!: PDFDocument;
  page!: PDFPage;
  font!: PDFFont;
  bold!: PDFFont;
  y = 0;
  readonly margin = 54;
  readonly width = 612;
  readonly height = 792;

  static async create(title?: string) {
    const w = new PdfWriter();
    w.doc = await PDFDocument.create();
    if (title) w.doc.setTitle(title);
    w.doc.setCreator("Kip");
    w.font = await w.doc.embedFont(StandardFonts.Helvetica);
    w.bold = await w.doc.embedFont(StandardFonts.HelveticaBold);
    w.newPage();
    return w;
  }

  get inner() { return this.width - 2 * this.margin; }

  newPage() {
    this.page = this.doc.addPage([this.width, this.height]);
    this.y = this.height - this.margin;
  }

  room(h: number) { if (this.y - h < this.margin) this.newPage(); }

  wrap(text: string, size: number, maxWidth: number, font = this.font): string[] {
    const lines: string[] = [];
    for (const rawPara of encodable(font, text).split("\n")) {
      let line = "";
      for (const word of rawPara.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(next, size) <= maxWidth) { line = next; continue; }
        if (line) lines.push(line);
        // A single word wider than the line gets cut into pieces.
        let w = word;
        while (font.widthOfTextAtSize(w, size) > maxWidth) {
          let n = w.length;
          while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > maxWidth) n--;
          lines.push(w.slice(0, n));
          w = w.slice(n);
        }
        line = w;
      }
      lines.push(line);
    }
    return lines;
  }

  text(text: string, opts: { size?: number; bold?: boolean; x?: number; width?: number; gap?: number; color?: [number, number, number] } = {}) {
    const size = opts.size ?? 10.5;
    const font = opts.bold ? this.bold : this.font;
    const x = opts.x ?? this.margin;
    const lead = size * 1.35;
    for (const line of this.wrap(text, size, opts.width ?? this.width - this.margin - x, font)) {
      this.room(lead);
      this.page.drawText(line, { x, y: this.y - size, size, font, color: rgb(...(opts.color ?? [0.1, 0.1, 0.1])) });
      this.y -= lead;
    }
    this.y -= opts.gap ?? 0;
  }

  /** Text placed at a fixed spot on the current line, for right-aligned amounts. */
  at(text: string, xRight: number, y: number, size = 10.5, bold = false) {
    const font = bold ? this.bold : this.font;
    const t = encodable(font, text);
    this.page.drawText(t, { x: xRight - font.widthOfTextAtSize(t, size), y, size, font, color: rgb(0.1, 0.1, 0.1) });
  }

  rule(gap = 6) {
    this.room(gap * 2);
    this.y -= gap;
    this.page.drawLine({ start: { x: this.margin, y: this.y }, end: { x: this.width - this.margin, y: this.y }, thickness: 0.6, color: rgb(0.75, 0.75, 0.75) });
    this.y -= gap;
  }

  table(rows: string[][], opts: { header?: boolean; size?: number } = {}) {
    if (!rows.length) return;
    const size = opts.size ?? 9.5;
    const cols = Math.max(...rows.map((r) => r.length));
    const colW = this.inner / cols;
    rows.forEach((r, ri) => {
      const bold = (opts.header ?? true) && ri === 0;
      const cells = Array.from({ length: cols }, (_, i) => this.wrap(plainText(r[i] ?? ""), size, colW - 8, bold ? this.bold : this.font));
      const h = Math.max(...cells.map((c) => c.length)) * size * 1.35 + 6;
      this.room(h);
      const top = this.y;
      cells.forEach((lines, ci) => lines.forEach((line, li) => {
        this.page.drawText(line, { x: this.margin + ci * colW + 4, y: top - 3 - size - li * size * 1.35, size, font: bold ? this.bold : this.font, color: rgb(0.1, 0.1, 0.1) });
      }));
      this.y -= h;
      this.page.drawLine({ start: { x: this.margin, y: this.y }, end: { x: this.width - this.margin, y: this.y }, thickness: bold ? 0.8 : 0.4, color: rgb(0.8, 0.8, 0.8) });
    });
    this.y -= 8;
  }

  blocks(blocks: Block[]) {
    for (const b of blocks) {
      if (b.kind === "heading") {
        const size = b.level === 1 ? 18 : b.level === 2 ? 14 : 12;
        this.y -= b.level === 1 ? 0 : 6;
        this.text(plainText(b.text), { size, bold: true, gap: 4 });
      } else if (b.kind === "paragraph") this.text(plainText(b.text), { gap: 6 });
      else if (b.kind === "bullet") {
        const mark = b.numbered ? `${b.numbered}.` : "•";
        this.room(14);
        this.page.drawText(encodable(this.font, mark), { x: this.margin + 6, y: this.y - 10.5, size: 10.5, font: this.font });
        this.text(plainText(b.text), { x: this.margin + 22, gap: 2 });
      } else this.table(b.rows);
    }
  }

  save() { return this.doc.save(); }
}
