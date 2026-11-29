// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { startPlugin, tempDir } from "./helpers.ts";

test("spreadsheets: reads, finds, adds and changes rows, keeps backups and formulas, stays in its folder", async () => {
  const dir = tempDir("sheets");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Prices");
  ws.addRow(["Item", "Price", "With tax"]).font = { bold: true };
  ws.addRow(["Water heater install", 1200, { formula: "B2*1.07", result: 1284 }]);
  ws.addRow(["Drain cleaning", 185, { formula: "B3*1.07", result: 197.95 }]);
  wb.addWorksheet("Notes").addRow(["Note"]);
  await wb.xlsx.writeFile(join(dir, "prices.xlsx"));
  writeFileSync(join(dir, "customers.csv"), "Name,ZIP,Phone\nLee Park,02134,555-0101\n");
  writeFileSync(join(tempDir("outside"), "secret.csv"), "x\n");

  const p = await startPlugin("spreadsheets", { SHEETS_FOLDER: dir });
  try {
    // Risk and labels come from the plugin itself.
    assert.deepEqual(p.tools.map((t) => `${t.spec.name}:${t.risk}`).sort(), [
      "spreadsheets__add_row:change", "spreadsheets__create_spreadsheet:change", "spreadsheets__find_rows:read",
      "spreadsheets__list_spreadsheets:read", "spreadsheets__read_spreadsheet:read", "spreadsheets__update_row:change",
    ]);
    assert.equal(p.byName.add_row.describe({ file: "jobs.csv" }), "Add a row to jobs.csv");

    const list = await p.call("list_spreadsheets");
    assert.match(list, /prices\.xlsx \(sheets: Prices, Notes\): 2 rows; columns Item, Price, With tax/);
    assert.match(list, /customers\.csv: 1 rows; columns Name, ZIP, Phone/);

    assert.match(await p.call("find_rows", { file: "prices.xlsx", text: "drain" }), /Row 3: Item: Drain cleaning \| Price: 185 \| With tax: 197.95/);
    assert.match(await p.call("find_rows", { file: "customers.csv", text: "lee" }), /ZIP: 02134/);

    // CSV: text stays text, and formula-looking text can't run when opened in Excel.
    assert.match(await p.call("add_row", { file: "customers.csv", values: { Name: "=HYPERLINK(\"http://x\")", ZIP: "00501" } }), /Added/);
    const csv = readFileSync(join(dir, "customers.csv"), "utf8");
    assert.match(csv, /Lee Park,02134,555-0101/);
    assert.match(csv, /"'=HYPERLINK\(""http:\/\/x""\)",00501,/);
    assert.equal(readdirSync(join(dir, ".kip-backups")).length, 1);

    // Excel: change one cell; the formula in another column stays a formula.
    assert.match(await p.call("update_row", { file: "prices.xlsx", row: 3, values: { price: 195 } }), /Before: Row 3: .*Price: 185[\s\S]*After: {2}Row 3: .*Price: 195/);
    assert.match(await p.call("add_row", { file: "prices.xlsx", values: { Item: "Faucet swap", Price: 240 } }), /Row 4: Item: Faucet swap \| Price: 240/);
    const back = new ExcelJS.Workbook();
    await back.xlsx.readFile(join(dir, "prices.xlsx"));
    const prices = back.getWorksheet("Prices")!;
    assert.equal(prices.getCell("B3").value, 195);
    assert.deepEqual((prices.getCell("C3").value as { formula: string }).formula, "B3*1.07");
    assert.equal(prices.getCell("A4").value, "Faucet swap");
    assert.ok(back.getWorksheet("Notes"));

    assert.match(await p.call("add_row", { file: "prices.xlsx", values: { Color: "red" } }), /no column called "Color"/);
    assert.match(await p.call("read_spreadsheet", { file: "../outside/secret.csv" }), /outside the folder/);
    assert.match(await p.call("read_spreadsheet", { file: "/etc/passwd.csv" }), /inside the folder/);
    try {
      symlinkSync(tempDir("elsewhere"), join(dir, "link"));
      assert.match(await p.call("create_spreadsheet", { file: "link/new.csv", columns: ["a"] }), /outside the folder/);
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EPERM") throw e; } // Windows without symlink rights

    assert.match(await p.call("create_spreadsheet", { file: "jobs/2026.xlsx", columns: ["Date", "Customer", "Hours"] }), /Made/);
    assert.ok(existsSync(join(dir, "jobs", "2026.xlsx")));
    assert.match(await p.call("create_spreadsheet", { file: "jobs/2026.xlsx", columns: ["x"] }), /already exists/);
    assert.match(await p.call("read_spreadsheet", { file: "jobs/2026.xlsx" }), /Columns: Date, Customer, Hours/);
  } finally { await p.close(); }
});
