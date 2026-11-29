// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { Document, Packer, Paragraph, TextRun } from "docx";
import { startPlugin, tempDir } from "./helpers.ts";

async function fillablePdf(path: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("Service request form", { x: 50, y: 740, size: 16, font });
  const form = doc.getForm();
  form.createTextField("Customer name").addToPage(page, { x: 50, y: 680, width: 300, height: 20 });
  form.createTextField("Address").addToPage(page, { x: 50, y: 640, width: 300, height: 20 });
  form.createCheckBox("Emergency").addToPage(page, { x: 50, y: 600, width: 14, height: 14 });
  const dd = form.createDropdown("Service");
  dd.addOptions(["Repair", "Install", "Inspection"]);
  dd.addToPage(page, { x: 50, y: 560, width: 200, height: 20 });
  writeFileSync(path, await doc.save());
}

test("documents: reads, fills PDF forms and Word templates as new files, writes new Word and PDF documents", async () => {
  const dir = tempDir("docs");
  await fillablePdf(join(dir, "request.pdf"));
  const tpl = new Document({ sections: [{ children: [
    new Paragraph({ children: [new TextRun("Dear "), new TextRun({ text: "{{customer}}", bold: true }), new TextRun(",")] }),
    new Paragraph("Your warranty for the {{item}} runs until {{until}}."),
  ] }] });
  writeFileSync(join(dir, "warranty-letter.docx"), await Packer.toBuffer(tpl));
  writeFileSync(join(dir, "notes.md"), "# Notes\nGate code is on the job sheet.\n");

  const p = await startPlugin("documents", { DOCUMENTS_FOLDER: dir });
  try {
    assert.deepEqual(p.tools.map((t) => `${t.spec.name.split("__")[1]}:${t.risk}`).sort(), [
      "create_document:draft", "fill_form:draft", "list_files:read", "list_form_fields:read", "read_file:read",
    ]);
    assert.deepEqual((await p.call("list_files")).split("\n"), ["notes.md", "request.pdf", "warranty-letter.docx"]);

    const fields = await p.call("list_form_fields", { file: "request.pdf" });
    assert.match(fields, /"Customer name" \(text\)/);
    assert.match(fields, /"Emergency" \(checkbox/);
    assert.match(fields, /"Service" \(pick from: Repair, Install, Inspection\)/);

    const filled = await p.call("fill_form", { file: "request.pdf", values: { "customer name": "Lee Park", Emergency: true, Service: "install", Color: "blue" } });
    assert.match(filled, /Saved the filled-in copy as request \(filled\)\.pdf/);
    assert.match(filled, /no field "Color"/);
    const form = (await PDFDocument.load(readFileSync(join(dir, "request (filled).pdf")))).getForm();
    assert.equal(form.getTextField("Customer name").getText(), "Lee Park");
    assert.equal(form.getCheckBox("Emergency").isChecked(), true);
    assert.deepEqual(form.getDropdown("Service").getSelected(), ["Install"]);
    assert.equal((await PDFDocument.load(readFileSync(join(dir, "request.pdf")))).getForm().getTextField("Customer name").getText(), undefined, "original unchanged");
    assert.match(await p.call("fill_form", { file: "request.pdf", values: {} }), /request \(filled 2\)\.pdf/);

    assert.match(await p.call("list_form_fields", { file: "warranty-letter.docx" }), /customer, item, until/);
    const letter = await p.call("fill_form", { file: "warranty-letter.docx", values: { customer: "Lee Park", item: "water heater" }, save_as: "letters/lee" });
    assert.match(letter, /letters\/lee\.docx/);
    assert.match(letter, /left blank: until/);
    const text = await p.call("read_file", { file: "letters/lee.docx" });
    assert.match(text, /Dear Lee Park,/);
    assert.match(text, /water heater runs until \{\{until\}\}/);
    assert.match(await p.call("fill_form", { file: "warranty-letter.docx", values: {}, save_as: "letters/lee.docx" }), /already exists/);

    const content = "# Job report\nVisited **Lee Park** on Dec 1 — replaced the valve.\n\n## Parts\n| Part | Qty |\n|---|---|\n| Valve | 1 |\n\n- Tested for leaks\n1. Bill the customer";
    assert.match(await p.call("create_document", { file: "reports/lee.docx", title: "Lee Park", content }), /Saved reports\/lee\.docx/);
    assert.match(await p.call("create_document", { file: "reports/lee.pdf", title: "Lee Park ✓", content }), /Saved reports\/lee\.pdf/);
    for (const f of ["reports/lee.docx", "reports/lee.pdf"]) {
      const t = await p.call("read_file", { file: f });
      assert.match(t, /Job report/, f);
      assert.match(t, /Valve/, f);
      assert.match(t, /Tested for leaks/, f);
    }
    assert.match(await p.call("create_document", { file: "reports/lee.pdf", content: "x" }), /already exists/);
    assert.match(await p.call("create_document", { file: "../evil.pdf", content: "x" }), /outside the folder/);
    assert.ok(!existsSync(join(dir, "..", "evil.pdf")));
  } finally { await p.close(); }
});
