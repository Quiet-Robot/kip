// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// Documents: lets Kip read PDF and Word files, fill in PDF forms and Word
// templates, and write new letters, reports and checklists as Word or PDF.
//
//   { "name": "documents", "use": "documents", "env": { "DOCUMENTS_FOLDER": "./Documents" } }
//
// Only files inside DOCUMENTS_FOLDER can be read or written. Kip never changes
// or replaces an existing file: filled-in forms and new documents are saved as
// new files for the owner to look over, like a draft email.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { PDFCheckBox, PDFDocument, PDFDropdown, type PDFField, PDFOptionList, PDFRadioGroup, PDFTextField } from "pdf-lib";
import { AlignmentType, Document, HeadingLevel, LevelFormat, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import Docxtemplater from "docxtemplater";
import PizZip from "pizzip";
import { z } from "zod";
import { action, defineIntegration } from "@quietrobot/kip-integrations";
import { folderFromEnv, listFiles, plainWriteError, safePath, shown } from "./lib/files.ts";
import { PdfWriter, parseBlocks, runs, type Block } from "./lib/layout.ts";

const ROOT = folderFromEnv("DOCUMENTS_FOLDER", "documents");
const TEXT = [".txt", ".md", ".csv", ".html", ".htm", ".eml", ".json"];
const READABLE = [".pdf", ".docx", ...TEXT];
const PAGE = 30_000;

async function textOf(p: string): Promise<string> {
  const ext = extname(p).toLowerCase();
  if (TEXT.includes(ext)) return readFileSync(p, "utf8");
  if (ext === ".pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(readFileSync(p)));
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  }
  if (ext === ".docx") {
    const mammoth = await import("mammoth");
    return (await mammoth.extractRawText({ buffer: readFileSync(p) })).value;
  }
  throw new Error(`Kip can read PDF, Word (.docx) and text files. "${basename(p)}" is none of those.`);
}

function existing(file: string) {
  const p = safePath(ROOT, file);
  if (!existsSync(p) || !statSync(p).isFile()) throw new Error(`There's no ${file} in the documents folder. Use list_files to see what's there.`);
  return p;
}

/** A new file's path. Never an existing file: the owner's originals are never replaced. */
function fresh(file: string, ext: string) {
  if (extname(file).toLowerCase() !== ext) file += ext;
  const p = safePath(ROOT, file);
  if (existsSync(p)) throw new Error(`${file} already exists, and Kip never replaces a file. Pick another name.`);
  mkdirSync(dirname(p), { recursive: true });
  return p;
}

/** "Lease.pdf" -> "Lease (filled).pdf", "Lease (filled 2).pdf", ... */
function filledName(file: string) {
  const ext = extname(file);
  const base = file.slice(0, -ext.length);
  for (let n = 1; ; n++) {
    const name = `${base} (filled${n > 1 ? ` ${n}` : ""})${ext}`;
    if (!existsSync(safePath(ROOT, name))) return name;
  }
}

// ---------- PDF forms ----------

async function pdfFields(p: string) {
  const doc = await PDFDocument.load(readFileSync(p), { ignoreEncryption: true });
  const form = doc.getForm();
  return { doc, form, fields: form.getFields() };
}

function describeField(f: PDFField): string {
  const name = f.getName();
  if (f instanceof PDFTextField) return `"${name}" (text)${f.getText() ? `: currently "${f.getText()}"` : ""}`;
  if (f instanceof PDFCheckBox) return `"${name}" (checkbox: true or false)${f.isChecked() ? ": currently checked" : ""}`;
  if (f instanceof PDFRadioGroup) return `"${name}" (pick one: ${f.getOptions().join(", ")})${f.getSelected() ? `: currently ${f.getSelected()}` : ""}`;
  if (f instanceof PDFDropdown || f instanceof PDFOptionList) return `"${name}" (pick from: ${f.getOptions().join(", ")})`;
  return `"${name}" (${f.constructor.name.replace(/^PDF/, "")}, Kip can't fill this kind)`;
}

// ---------- Word templates ----------

/** Placeholders like {{customer}} or {customer} in a Word file. */
async function wordPlaceholders(p: string) {
  const text = await textOf(p);
  const double = text.includes("{{");
  const re = double ? /\{\{\s*([^{}]+?)\s*\}\}/g : /\{\s*([^{}]+?)\s*\}/g;
  return { double, names: [...new Set([...text.matchAll(re)].map((m) => m[1]))] };
}

// ---------- new documents ----------

function wordDoc(title: string | undefined, blocks: Block[]) {
  const children: (Paragraph | Table)[] = [];
  if (title) children.push(new Paragraph({ text: title, heading: HeadingLevel.TITLE }));
  const textRuns = (t: string) => runs(t).map((r) => new TextRun({ text: r.text, bold: r.bold }));
  for (const b of blocks) {
    if (b.kind === "heading") children.push(new Paragraph({ children: textRuns(b.text), heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][b.level - 1] }));
    else if (b.kind === "paragraph") children.push(new Paragraph({ children: textRuns(b.text), spacing: { after: 120 } }));
    else if (b.kind === "bullet") children.push(new Paragraph({ children: textRuns(b.text), numbering: { reference: b.numbered ? "numbers" : "bullets", level: 0 } }));
    else {
      const cols = Math.max(...b.rows.map((r) => r.length));
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: b.rows.map((r, ri) => new TableRow({
          tableHeader: ri === 0,
          children: Array.from({ length: cols }, (_, i) => new TableCell({ children: [new Paragraph({ children: runs(r[i] ?? "").map((x) => new TextRun({ text: x.text, bold: x.bold || ri === 0 })) })] })),
        })),
      }));
      children.push(new Paragraph({ text: "" }));
    }
  }
  return new Document({
    creator: "Kip",
    title: title ?? "",
    numbering: {
      config: [
        { reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] },
        { reference: "numbers", levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] },
      ],
    },
    sections: [{ children }],
  });
}

const fileArg = z.string().describe('File name inside the documents folder, e.g. "contracts/service-agreement.pdf"');

await defineIntegration({
  name: "documents",
  actions: [
    action({
      name: "list_files",
      description: "List the PDF, Word and text files in the documents folder (or one folder inside it).",
      readOnly: true,
      input: { folder: z.string().optional() },
      handler: ({ folder }) => {
        const dir = folder ? safePath(ROOT, folder) : ROOT;
        if (!existsSync(dir)) return `There's no folder called ${folder}.`;
        const files = listFiles(dir, READABLE).map((f) => (folder ? shown(ROOT, join(dir, f)) : f));
        return files.length ? files.join("\n") : "No documents here yet.";
      },
    }),
    action({
      name: "read_file",
      description: "Read the text of a PDF, Word (.docx) or text file. Long files come in parts: use start to read on. Scanned paper with no text layer can't be read.",
      readOnly: true,
      input: { file: fileArg, start: z.number().int().min(0).optional() },
      handler: async ({ file, start }) => {
        const text = (await textOf(existing(file))).trim();
        if (!text) return `${file} has no readable text. It may be a scanned page.`;
        const from = start ?? 0;
        const part = text.slice(from, from + PAGE);
        const more = from + PAGE < text.length ? `\n\n(…more: continue with start ${from + PAGE} of ${text.length})` : "";
        return `${file}${from ? ` from character ${from}` : ""}:\n\n${part}${more}`;
      },
    }),
    action({
      name: "list_form_fields",
      description: "Show the blanks to fill in: the form fields of a fillable PDF, or the {{placeholders}} in a Word template.",
      readOnly: true,
      input: { file: fileArg },
      handler: async ({ file }) => {
        const p = existing(file);
        const ext = extname(p).toLowerCase();
        if (ext === ".pdf") {
          const { fields } = await pdfFields(p);
          if (!fields.length) return `${file} has no fillable fields. Kip can only fill PDFs made as forms (with boxes you can type in).`;
          return `${file} has ${fields.length} fields:\n${fields.map(describeField).join("\n")}`;
        }
        if (ext === ".docx") {
          const { names, double } = await wordPlaceholders(p);
          if (!names.length) return `${file} has no placeholders. Put names in curly braces where text should go, like {{customer}}.`;
          return `${file} has these placeholders (${double ? "{{name}}" : "{name}"} style): ${names.join(", ")}`;
        }
        throw new Error("Kip can fill PDF forms and Word (.docx) templates.");
      },
    }),
    action({
      name: "fill_form",
      description: "Fill in a PDF form or a Word template and save it as a NEW file next to the original (the original is never changed). Get the field names first with list_form_fields. Checkboxes take true or false.",
      risk: "draft",
      label: "Fill in {file}",
      input: {
        file: fileArg,
        values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
        save_as: z.string().optional().describe("Name for the filled-in copy. Leave out for \"<name> (filled)\"."),
        flatten: z.boolean().optional().describe("PDF only: make the filled form uneditable. Default false."),
      },
      handler: async ({ file, values, save_as, flatten }) => {
        const p = existing(file);
        const ext = extname(p).toLowerCase();
        if (ext !== ".pdf" && ext !== ".docx") throw new Error("Kip can fill PDF forms and Word (.docx) templates.");
        const outName = save_as ? (extname(save_as).toLowerCase() === ext ? save_as : save_as + ext) : filledName(file);
        const out = fresh(outName, ext);
        const problems: string[] = [];
        if (ext === ".pdf") {
          const { doc, form, fields } = await pdfFields(p);
          if (!fields.length) throw new Error(`${file} has no fillable fields.`);
          const byName = new Map(fields.map((f) => [f.getName().toLowerCase(), f]));
          for (const [k, v] of Object.entries(values)) {
            const f = byName.get(k.toLowerCase());
            if (!f) { problems.push(`no field "${k}"`); continue; }
            try {
              if (f instanceof PDFTextField) f.setText(String(v));
              else if (f instanceof PDFCheckBox) (v === true || /^(true|yes|x|checked|on)$/i.test(String(v)) ? f.check() : f.uncheck());
              else if (f instanceof PDFRadioGroup || f instanceof PDFDropdown || f instanceof PDFOptionList) {
                const opt = f.getOptions().find((o) => o.toLowerCase() === String(v).toLowerCase());
                if (!opt) { problems.push(`"${k}" must be one of ${f.getOptions().join(", ")}`); continue; }
                f.select(opt);
              } else problems.push(`"${k}" is a kind of field Kip can't fill`);
            } catch (e) { problems.push(`"${k}": ${(e as Error).message.slice(0, 80)}`); }
          }
          if (flatten) form.flatten();
          try { writeFileSync(out, await doc.save()); } catch (e) { throw plainWriteError(e, outName); }
        } else {
          const { double, names } = await wordPlaceholders(p);
          const zip = new PizZip(readFileSync(p));
          const given = new Map(Object.entries(values).map(([k, v]) => [k.trim().toLowerCase(), String(v)]));
          const tpl = new Docxtemplater(zip, {
            paragraphLoop: true, linebreaks: true,
            delimiters: double ? { start: "{{", end: "}}" } : { start: "{", end: "}" },
            // Blanks the owner didn't give stay visible so nothing is silently left empty.
            nullGetter: (part) => (double ? `{{${part.value}}}` : `{${part.value}}`),
            parser: (tag) => ({ get: () => given.get(tag.trim().toLowerCase()) }),
          });
          tpl.render();
          for (const k of given.keys()) if (!names.some((n) => n.toLowerCase() === k)) problems.push(`no placeholder "${k}"`);
          const missing = names.filter((n) => !given.has(n.toLowerCase()));
          if (missing.length) problems.push(`left blank: ${missing.join(", ")}`);
          try { writeFileSync(out, tpl.getZip().generate({ type: "nodebuffer", compression: "DEFLATE" })); } catch (e) { throw plainWriteError(e, outName); }
        }
        return `Saved the filled-in copy as ${shown(ROOT, out)} for the owner to look over. ${file} is unchanged.${problems.length ? `\nNot filled: ${problems.join("; ")}.` : ""}`;
      },
    }),
    action({
      name: "create_document",
      description: 'Write a new Word (.docx) or PDF document: a letter, a report, a checklist, job notes. Write the content with "# Heading", "## Section", "- bullet", "1. step", "| table | row |" and **bold**. Saved as a new file for the owner to look over; never replaces a file.',
      risk: "draft",
      label: "Write a new document {file}",
      input: {
        file: z.string().describe('New file name ending in .docx or .pdf, e.g. "letters/lee-park-warranty.docx"'),
        title: z.string().optional(),
        content: z.string().min(1).max(100_000),
      },
      handler: async ({ file, title, content }) => {
        const ext = extname(file).toLowerCase();
        if (ext !== ".docx" && ext !== ".pdf") throw new Error('End the file name with .docx (Word) or .pdf.');
        const out = fresh(file, ext);
        const blocks = parseBlocks(content);
        let bytes: Uint8Array | Buffer;
        if (ext === ".docx") bytes = await Packer.toBuffer(wordDoc(title, blocks));
        else {
          const pdf = await PdfWriter.create(title);
          if (title) pdf.text(title, { size: 20, bold: true, gap: 10 });
          pdf.blocks(blocks);
          bytes = await pdf.save();
        }
        try { writeFileSync(out, bytes); } catch (e) { throw plainWriteError(e, file); }
        return `Saved ${shown(ROOT, out)} for the owner to look over.`;
      },
    }),
  ],
}).serveStdio();
