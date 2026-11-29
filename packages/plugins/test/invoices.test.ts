// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startPlugin, tempDir } from "./helpers.ts";

test("invoices: exact totals in cents, numbered PDFs, paid and overdue tracking", async () => {
  const dir = tempDir("inv");
  const p = await startPlugin("invoices", {
    INVOICES_FOLDER: dir, BUSINESS_NAME: "Test Plumbing Co", BUSINESS_ADDRESS: "12 Main St|Springfield, IN 46000",
    BUSINESS_PHONE: "(555) 555-0100", INVOICE_TAX_RATE: "7", INVOICE_DUE_DAYS: "30", INVOICE_PAYMENT_TERMS: "Pay by check. Thank you!",
  });
  try {
    assert.deepEqual(p.tools.map((t) => `${t.spec.name.split("__")[1]}:${t.risk}`).sort(), ["cancel_invoice:change", "list_invoices:read", "make_invoice:draft", "mark_invoice_paid:change"]);
    // 0.1 + 0.2 style float errors must not reach the total.
    const out = await p.call("make_invoice", {
      customer_name: "Lee Park", customer_address: "4 Elm Ct|Springfield, IN", date: "2026-10-01",
      items: [
        { description: "Service call", quantity: 1, unit_price: 185 },
        { description: "Labor (hours)", quantity: 2.5, unit_price: 95.1, taxable: false },
        { description: "Shutoff valve", quantity: 3, unit_price: 12.99 },
      ],
      discount: 20,
    });
    // subtotal 185 + 237.75 + 38.97 = 461.72; taxable 223.97, discount share 20*223.97/461.72 = 9.70 -> base 214.27, tax 15.00
    assert.match(out, /Made invoice INV-1001/);
    assert.match(out, /Labor \(hours\): 2.5 x \$95.10 = \$237.75/);
    assert.match(out, /Subtotal \$461.72, discount -\$20.00, tax \(7%\) \$15.00/);
    assert.match(out, /Total due \$456.72 by 2026-10-31/);
    assert.match(out, /Nothing was sent/);

    const pdfPath = join(dir, "2026", "INV-1001 Lee Park.pdf");
    const { extractText, getDocumentProxy } = await import("unpdf");
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(readFileSync(pdfPath))), { mergePages: true });
    for (const s of ["Test Plumbing Co", "INVOICE", "INV-1001", "Lee Park", "Shutoff valve", "$456.72", "Pay by check"]) assert.ok(text.includes(s), `${s} in PDF`);

    assert.match(await p.call("make_invoice", { customer_name: "Ana Ruiz", items: [{ description: "Drain cleaning", quantity: 1, unit_price: 150 }], tax_rate: 0 }), /INV-1002[\s\S]*Total due \$150.00/);
    assert.match(await p.call("list_invoices", { status: "overdue" }), /INV-1001 {2}Lee Park {2}\$456.72 {2}unpaid, due 2026-10-31, OVERDUE/);
    assert.match(await p.call("mark_invoice_paid", { number: "inv-1001", paid_on: "2026-11-02", how: "check 1042" }), /Marked INV-1001/);
    assert.match(await p.call("list_invoices", { status: "paid" }), /paid 2026-11-02 \(check 1042\)/);
    assert.match(await p.call("cancel_invoice", { number: "INV-1001" }), /already paid/);
    assert.match(await p.call("cancel_invoice", { number: "INV-1002" }), /Canceled INV-1002/);
    assert.match(await p.call("make_invoice", { customer_name: "Lee Park", items: [{ description: "x", quantity: 1, unit_price: 1 }] }), /INV-1003/);
    assert.match(await p.call("list_invoices", {}), /INV-1003[\s\S]*INV-1002 .*canceled[\s\S]*INV-1001/);
  } finally { await p.close(); }
});
