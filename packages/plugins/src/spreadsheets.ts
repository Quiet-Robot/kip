// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// Spreadsheets: lets Kip look things up in the business's Excel (.xlsx) and CSV
// files, and add or change rows when the owner asks.
//
//   { "name": "sheets", "use": "spreadsheets", "env": { "SHEETS_FOLDER": "./Spreadsheets" } }
//
// Only files inside SHEETS_FOLDER can be read or changed. Row 1 of each sheet
// is the column names. Before any change, the file is copied to
// SHEETS_FOLDER/.kip-backups, so every change can be undone by hand.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { extname } from "node:path";
import ExcelJS from "exceljs";
import { z } from "zod";
import { action, defineIntegration } from "@quietrobot/kip-integrations";
import { backup, folderFromEnv, listFiles, plainWriteError, safePath } from "./lib/files.ts";
import { neutralize, parseCsv, toCsv } from "./lib/csv.ts";

const ROOT = folderFromEnv("SHEETS_FOLDER", "spreadsheets");
const EXTS = [".xlsx", ".csv"];
const MAX_ROWS = 200;

type Value = string | number | boolean | null;

/** A cell as plain text or number: formulas give their last result, dates become YYYY-MM-DD. */
function plain(v: ExcelJS.CellValue): Value {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString().slice(0, v.getUTCHours() || v.getUTCMinutes() ? 16 : 10).replace("T", " ");
  if (typeof v === "object") {
    if ("result" in v) return plain(v.result as ExcelJS.CellValue);
    if ("richText" in v) return v.richText.map((r) => r.text).join("");
    if ("text" in v) return String(v.text);
    if ("error" in v) return String(v.error);
    if ("sharedFormula" in v || "formula" in v) return null;
    return JSON.stringify(v);
  }
  return v as Value;
}

const isEmpty = (r: Value[]) => r.every((c) => c === null || c === "");

interface Sheet {
  file: string;
  sheets: string[];
  name: string;
  rows: Value[][];
  /** Writes rows back. Only the rows given are touched in Excel files, so formatting elsewhere stays. */
  save(changes: { row: number; values: Value[] }[]): Promise<void>;
}

function check(file: string) {
  const p = safePath(ROOT, file);
  if (!EXTS.includes(extname(p).toLowerCase())) throw new Error(`Kip can open .xlsx and .csv files. "${file}" is neither.`);
  return p;
}

async function open(file: string, sheet?: string): Promise<Sheet> {
  const p = check(file);
  if (!existsSync(p)) throw new Error(`There's no ${file} in the spreadsheets folder. Use list_spreadsheets to see what's there.`);
  if (extname(p).toLowerCase() === ".csv") {
    const rows: Value[][] = parseCsv(readFileSync(p, "utf8"));
    while (rows.length && isEmpty(rows.at(-1)!)) rows.pop();
    return {
      file, sheets: ["(csv)"], name: "(csv)", rows,
      async save(changes) {
        const out = rows.map((r) => r.map((c) => (c == null ? "" : String(c))));
        for (const c of changes) out[c.row - 1] = c.values.map((v) => (v == null ? "" : typeof v === "string" ? neutralize(v) : String(v)));
        for (let i = 0; i < out.length; i++) out[i] ??= [];
        try { writeFileSync(p, toCsv(out)); } catch (e) { throw plainWriteError(e, file); }
      },
    };
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(p);
  const names = wb.worksheets.map((w) => w.name);
  const ws = sheet ? wb.worksheets.find((w) => w.name.toLowerCase() === sheet.toLowerCase()) : wb.worksheets[0];
  if (!ws) throw new Error(`${file} has no sheet called "${sheet}". Its sheets are: ${names.join(", ")}.`);
  const rows: Value[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const vals: Value[] = [];
    for (let c = 1; c <= ws.columnCount; c++) vals.push(plain(row.getCell(c).value));
    rows[n - 1] = vals;
  });
  for (let i = 0; i < rows.length; i++) rows[i] ??= [];
  while (rows.length && isEmpty(rows.at(-1)!)) rows.pop();
  return {
    file, sheets: names, name: ws.name, rows,
    async save(changes) {
      for (const c of changes) {
        const row = ws.getRow(c.row);
        const above = c.row > 2 ? ws.getRow(c.row - 1) : null;
        c.values.forEach((v, i) => {
          const cell = row.getCell(i + 1);
          // Plain values only: text is stored as text, never as a formula.
          if (v === undefined) return;
          cell.value = v;
          if (above && !cell.style?.numFmt) cell.style = { ...above.getCell(i + 1).style };
        });
        row.commit();
      }
      try { await wb.xlsx.writeFile(p); } catch (e) { throw plainWriteError(e, file); }
    },
  };
}

const headers = (s: Sheet) => (s.rows[0] ?? []).map((h) => String(h ?? "").trim());

function describeRow(s: Sheet, n: number): string {
  const h = headers(s);
  const r = s.rows[n - 1] ?? [];
  const parts = h.map((name, i) => (r[i] == null || r[i] === "" ? null : `${name || `Column ${i + 1}`}: ${r[i]}`)).filter(Boolean);
  return `Row ${n}: ${parts.join(" | ") || "(empty)"}`;
}

/** Maps { "Column name": value } onto the sheet's columns. Unknown names are an error, so nothing lands in the wrong place. */
function place(s: Sheet, values: Record<string, Value>, base: Value[]): Value[] {
  const h = headers(s).map((x) => x.toLowerCase());
  const out = [...base];
  while (out.length < h.length) out.push(null);
  const unknown: string[] = [];
  for (const [k, v] of Object.entries(values)) {
    const i = h.indexOf(k.trim().toLowerCase());
    if (i < 0) unknown.push(k); else out[i] = v;
  }
  if (unknown.length) throw new Error(`${s.file} has no column called ${unknown.map((u) => `"${u}"`).join(", ")}. Its columns are: ${headers(s).join(", ")}.`);
  return out;
}

const cellValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const fileArg = z.string().describe('File name inside the spreadsheets folder, e.g. "price-list.xlsx" or "jobs/2026.csv"');
const sheetArg = z.string().optional().describe("Sheet (tab) name in an Excel file. Leave out for the first sheet.");

await defineIntegration({
  name: "spreadsheets",
  actions: [
    action({
      name: "list_spreadsheets",
      description: "List the Excel and CSV files Kip can use, with their sheets and column names.",
      readOnly: true,
      input: {},
      handler: async () => {
        const files = listFiles(ROOT, EXTS);
        if (!files.length) return "The spreadsheets folder is empty.";
        const lines: string[] = [];
        for (const f of files.slice(0, 50)) {
          try {
            const s = await open(f);
            lines.push(`${f}${s.sheets.length > 1 ? ` (sheets: ${s.sheets.join(", ")})` : ""}: ${Math.max(s.rows.length - 1, 0)} rows; columns ${headers(s).filter(Boolean).join(", ") || "(none)"}`);
          } catch (e) { lines.push(`${f}: couldn't open (${(e as Error).message.slice(0, 100)})`); }
        }
        if (files.length > 50) lines.push(`…and ${files.length - 50} more`);
        return lines.join("\n");
      },
    }),
    action({
      name: "read_spreadsheet",
      description: "Read rows from a spreadsheet. Row 1 holds the column names. Returns up to 200 rows at a time; use start_row to read further.",
      readOnly: true,
      input: { file: fileArg, sheet: sheetArg, start_row: z.number().int().min(2).optional(), max_rows: z.number().int().min(1).max(MAX_ROWS).optional() },
      handler: async ({ file, sheet, start_row, max_rows }) => {
        const s = await open(file, sheet);
        const from = start_row ?? 2;
        const to = Math.min(s.rows.length, from + (max_rows ?? 50) - 1);
        const lines = [`${file}${s.sheets.length > 1 ? `, sheet ${s.name}` : ""}: rows 2 to ${s.rows.length} hold data. Columns: ${headers(s).join(", ")}`];
        for (let n = from; n <= to; n++) lines.push(describeRow(s, n));
        if (to < s.rows.length) lines.push(`(more rows: continue with start_row ${to + 1})`);
        return lines.join("\n");
      },
    }),
    action({
      name: "find_rows",
      description: "Find rows that contain some text (not case sensitive), optionally only in one column. Good for looking up a price, a part, a customer or a job.",
      readOnly: true,
      input: { file: fileArg, sheet: sheetArg, text: z.string().min(1), column: z.string().optional() },
      handler: async ({ file, sheet, text, column }) => {
        const s = await open(file, sheet);
        const h = headers(s).map((x) => x.toLowerCase());
        const col = column ? h.indexOf(column.trim().toLowerCase()) : -1;
        if (column && col < 0) throw new Error(`${file} has no column called "${column}". Its columns are: ${headers(s).join(", ")}.`);
        const needle = text.toLowerCase();
        const hits: string[] = [];
        for (let n = 2; n <= s.rows.length && hits.length < 50; n++) {
          const r = s.rows[n - 1] ?? [];
          const cells = col >= 0 ? [r[col]] : r;
          if (cells.some((c) => c != null && String(c).toLowerCase().includes(needle))) hits.push(describeRow(s, n));
        }
        return hits.length ? hits.join("\n") : `No rows in ${file} contain "${text}".`;
      },
    }),
    action({
      name: "add_row",
      description: 'Add a row at the bottom of a spreadsheet. Give values by column name, e.g. {"Date": "2026-12-01", "Customer": "Lee", "Hours": 3}.',
      risk: "change",
      label: "Add a row to {file}",
      input: { file: fileArg, sheet: sheetArg, values: z.record(z.string(), cellValue) },
      handler: async ({ file, sheet, values }) => {
        const s = await open(file, sheet);
        if (!headers(s).some(Boolean)) throw new Error(`${file} has no column names in row 1, so Kip can't tell where values go.`);
        const row = s.rows.length + 1;
        const vals = place(s, values, []);
        const saved = backup(ROOT, safePath(ROOT, file));
        await s.save([{ row, values: vals }]);
        s.rows[row - 1] = vals;
        return `Added to ${file}. ${describeRow(s, row)}${saved ? `\n(Copy of the file before the change: ${saved})` : ""}`;
      },
    }),
    action({
      name: "update_row",
      description: "Change some values in one row of a spreadsheet. Find the row number first with find_rows or read_spreadsheet. Only the columns you give change.",
      risk: "change",
      label: "Change row {row} of {file}",
      input: { file: fileArg, sheet: sheetArg, row: z.number().int().min(2), values: z.record(z.string(), cellValue) },
      handler: async ({ file, sheet, row, values }) => {
        const s = await open(file, sheet);
        if (row > s.rows.length) throw new Error(`${file} has data only up to row ${s.rows.length}. Use add_row for a new row.`);
        const before = describeRow(s, row);
        const vals = place(s, values, s.rows[row - 1] ?? []);
        // Only the columns asked for are written, so formulas in other cells stay.
        const h = headers(s).map((x) => x.toLowerCase());
        const changed = vals.map((v, i) => (Object.keys(values).some((k) => k.trim().toLowerCase() === h[i]) ? v : undefined)) as Value[];
        const saved = backup(ROOT, safePath(ROOT, file));
        if (extname(file).toLowerCase() === ".csv") await s.save([{ row, values: vals }]);
        else await s.save([{ row, values: changed }]);
        s.rows[row - 1] = vals;
        return `Changed ${file}.\nBefore: ${before}\nAfter:  ${describeRow(s, row)}${saved ? `\n(Copy of the file before the change: ${saved})` : ""}`;
      },
    }),
    action({
      name: "create_spreadsheet",
      description: "Make a new, empty spreadsheet with the given column names. Never replaces a file that already exists.",
      risk: "change",
      label: "Make a new spreadsheet {file}",
      input: { file: fileArg, columns: z.array(z.string().min(1)).min(1).max(50) },
      handler: async ({ file, columns }) => {
        const p = check(file);
        if (existsSync(p)) throw new Error(`${file} already exists. Pick another name.`);
        const { mkdirSync } = await import("node:fs");
        const { dirname } = await import("node:path");
        mkdirSync(dirname(p), { recursive: true });
        if (extname(p).toLowerCase() === ".csv") {
          writeFileSync(p, toCsv([columns.map(neutralize)]));
        } else {
          const wb = new ExcelJS.Workbook();
          const ws = wb.addWorksheet("Sheet1");
          ws.addRow(columns).font = { bold: true };
          ws.columns.forEach((c) => { c.width = 18; });
          await wb.xlsx.writeFile(p);
        }
        return `Made ${file} with columns ${columns.join(", ")}.`;
      },
    }),
  ],
}).serveStdio();
