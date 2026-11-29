// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The plugins inside a real Kip: reads and drafts run, changes wait for the
// owner unless their own words cover them, and nothing changes before an OK.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createKip, type Kip } from "../../core/src/index.ts";
import { FakeModel, call, isChecker, text, turnNo } from "../../core/test/fake-model.ts";
import { tempDir } from "./helpers.ts";

const waitFor = async (kip: Kip, id: string, statuses = ["done", "failed", "waiting_approval", "stopped"]) => {
  for (let i = 0; i < 400; i++) {
    const r = kip.engine.getRun(id)!;
    if (statuses.includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("run did not settle");
};

test("plugins in Kip: lookups and drafts run, a change the owner didn't ask for waits, and runs only after OK", async () => {
  const sheets = tempDir("e2e-sheets");
  const invoices = tempDir("e2e-inv");
  writeFileSync(join(sheets, "prices.csv"), "Item,Price\nDrain cleaning,150\n");
  writeFileSync(join(sheets, "jobs.csv"), "Date,Customer,Total\n");
  const fake = await new FakeModel((r) => {
    if (isChecker(r)) return [call("decide", { covered: false, quote: "", confidence: 0.9, reason: "The owner asked for an invoice, not a change to the job log." })];
    switch (turnNo(r)) {
      case 0: return [call("sheets__find_rows", { file: "prices.csv", text: "drain" })];
      case 1: return [call("invoices__make_invoice", { customer_name: "Lee Park", items: [{ description: "Drain cleaning", quantity: 1, unit_price: 150 }], date: "2026-12-01" })];
      case 2: return [call("sheets__add_row", { file: "jobs.csv", values: { Date: "2026-12-01", Customer: "Lee Park", Total: 150 } })];
      default: return [text("Made the invoice and logged the job.")];
    }
  }).start();
  const kip = await createKip({
    business: { name: "Test Plumbing Co" },
    models: { cloud: { baseURL: fake.url, apiKey: "t" } },
    integrations: [
      { name: "sheets", use: "spreadsheets", env: { SHEETS_FOLDER: sheets } },
      { name: "invoices", use: "invoices", env: { INVOICES_FOLDER: invoices, BUSINESS_NAME: "Test Plumbing Co" } },
      { name: "nope", use: "../../etc/evil" },
      { name: "nokey", use: "email", env: { EMAIL_PASSWORD: "${KIP_TEST_NOT_SET}" } },
    ],
  }, { dbPath: ":memory:" });
  try {
    assert.deepEqual(kip.integrations.map((i) => i.name), ["sheets", "invoices"]);
    const failed = kip.audit.list().filter((e) => e.action === "integration.failed").map((e) => JSON.stringify(e.detail)).join("\n");
    assert.match(failed, /no plugin called/);
    assert.match(failed, /EMAIL_PASSWORD is set to \$\{KIP_TEST_NOT_SET\}, but there's no KIP_TEST_NOT_SET in .env/);

    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "What do we charge for drain cleaning? Make Lee Park an invoice for one." }, wait: true });
    let r = await waitFor(kip, r0.id);
    assert.equal(r.status, "waiting_approval", r.error ?? "");
    const checks = kip.audit.list({ runId: r.id }).filter((e) => e.action === "check").map((e) => `${e.detail.tool}:${e.detail.decision}:${e.detail.layer}`).reverse();
    assert.deepEqual(checks, ["sheets__find_rows:allow:rules", "invoices__make_invoice:allow:rules", "sheets__add_row:ask:checker"]);
    assert.ok(existsSync(join(invoices, "2026", "INV-1001 Lee Park.pdf")), "the draft invoice was made");
    assert.equal(readFileSync(join(sheets, "jobs.csv"), "utf8"), "Date,Customer,Total\n", "nothing written before the OK");

    const ap = kip.db.prepare("select * from approvals").get() as { id: string; summary: string };
    assert.equal(ap.summary, "Add a row to jobs.csv");
    assert.equal((await kip.engine.decide(ap.id, true, "Dana")).ok, true);
    r = await waitFor(kip, r0.id, ["done", "failed"]);
    assert.equal(r.status, "done", r.error ?? "");
    assert.match(readFileSync(join(sheets, "jobs.csv"), "utf8"), /2026-12-01,Lee Park,150/);
  } finally { await kip.close(); await fake.stop(); }
});
