// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Apprentice, ApprenticeError, apprenticeSettings, Audit, Checker, DataRules, DEFAULT_POLICY, Models, createKip, createServer, defineTool, openDb, validateRules,
  type Kip, type Tool, type Verdict, type LogicRule,
} from "../src/index.ts";
import { FakeModel, call, text, isChecker, turnNo, lastUser, type FakeRequest } from "./fake-model.ts";

const docsDir = mkdtempSync(join(tmpdir(), "kip-apprentice-docs-"));
writeFileSync(join(docsDir, "rate-card.md"), "# Rate card 2026\nStandard service call: $185 per visit.\n");

const payInvoice = defineTool({
  risk: "money",
  spec: { name: "pay_invoice", description: "Pay a supplier invoice.", input_schema: { type: "object", properties: { payee: { type: "string" }, amount: { type: "number" } } } },
  describe: (a) => `Pay ${a.payee} $${a.amount}`,
  run: async () => { throw new Error("a payment must never run in apprentice mode"); },
});

const waitFor = async (kip: Kip, id: string) => {
  for (let i = 0; i < 200; i++) {
    const r = kip.engine.getRun(id)!;
    if (["done", "failed", "waiting_approval", "stopped"].includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("run did not settle");
};

async function makeKip(script: (r: FakeRequest) => ReturnType<FakeModel["script"]>, apprentice: KipApprentice = true, policy: Partial<typeof DEFAULT_POLICY> = {}) {
  const fake = await new FakeModel(script).start();
  const kip = await createKip({
    business: { name: "Test Plumbing Co" },
    documents: docsDir,
    models: { cloud: { baseURL: fake.url, apiKey: "test", model: "claude-opus-5-5" } },
    policy,
    apprentice,
  }, { dbPath: ":memory:", extraTools: [payInvoice] });
  return { fake, kip };
}
type KipApprentice = Parameters<typeof createKip>[0]["apprentice"];

// ---------------- settings ----------------

test("apprentice settings: off by default, on from config or KIP_APPRENTICE, and only reads and calculations may run", () => {
  assert.equal(apprenticeSettings(undefined).on, false);
  assert.equal(apprenticeSettings(true).on, true);
  assert.equal(apprenticeSettings(undefined, { KIP_APPRENTICE: "1" }).on, true);
  assert.equal(apprenticeSettings(false, { KIP_APPRENTICE: "1" }).on, true, ".env turns it on, like the other KIP_ settings");
  assert.deepEqual(apprenticeSettings({ judge: "code" }), { on: true, judge: "code", questionsPerDay: 3, runs: ["read", "compute"], internalDrafts: true });
  assert.throws(() => apprenticeSettings({ runs: ["read", "outside"] } as never), ApprenticeError);
  assert.throws(() => apprenticeSettings({ runs: ["draft"] } as never), ApprenticeError);
  assert.throws(() => apprenticeSettings({ judge: "maybe" } as never), ApprenticeError);
  assert.throws(() => apprenticeSettings({ questionsPerDay: 0 }), ApprenticeError);
});

test("the apprentice block comes first: it beats auto-allow, the owner's allow rules and the money rule", async () => {
  const db = openDb(":memory:");
  const allowAll: LogicRule = { if: { tool: ["t_outside", "t_change", "t_draft"] }, then: "allow" };
  const checker = new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, autoAllow: ["t_change"], logic: [allowAll] });
  checker.apprentice = new Apprentice(db, new Audit(db), apprenticeSettings({ judge: "code" }));
  const mk = (risk: Tool["risk"]) => defineTool({ risk, spec: { name: `t_${risk}`, description: "", input_schema: { type: "object", properties: {} } }, describe: () => "", run: async () => "" });
  const base = { args: { to: "sara@acme.test" }, realArgs: { to: "sara@acme.test" }, mode: "owner" as const, ownerText: ["email sara@acme.test"], route: "cloud" as const, cloudAllowed: true };
  for (const risk of ["read", "compute"] as const) assert.equal((await checker.check({ ...base, tool: mk(risk) })).decision, "allow", risk);
  for (const risk of ["draft", "change", "outside", "money"] as const) {
    const v = await checker.check({ ...base, tool: mk(risk) });
    assert.equal(v.decision, "block", risk);
    assert.equal(v.layer, "apprentice", risk);
    assert.ok(v.wouldBe, risk);
  }
  // What Kip would have done is what Kip Check decides with apprentice mode off.
  assert.equal((await checker.check({ ...base, tool: mk("change") })).wouldBe!.decision, "allow", "auto-allowed");
  assert.equal((await checker.check({ ...base, tool: mk("money") })).wouldBe!.decision, "ask", "money always asks");
  assert.equal((await checker.check({ ...base, tool: mk("outside") })).wouldBe!.decision, "allow", "the owner's allow rule, with a named recipient");
  // fixedRules, which approving an edited card and sending a draft both pass through, refuses too.
  assert.equal(checker.fixedRules({ ...base, tool: mk("outside") })?.layer, "apprentice");
});

// ---------------- end to end ----------------

test("apprentice mode, end to end: reads run, nothing is drafted, sent, paid or remembered, and the log says what Kip would have done", async () => {
  const { fake, kip } = await makeKip((r) => {
    if (isChecker(r)) return [call("decide", { covered: true, quote: "send it to sara@acme.test", confidence: 0.95, reason: "The owner asked to send it." })];
    switch (turnNo(r)) {
      case 0: return [call("search_documents", { query: "service call" })];
      case 1: return [
        call("send_email", { to: "sara@acme.test", subject: "Your quote", body: "$185" }),
        call("pay_invoice", { payee: "Acme Supply", amount: 1250 }),
        call("remember", { fact: "Sara prefers email", owner_quote: "send it to sara@acme.test" }),
        call("no_such_action", {}),
      ];
      default:
        assert.match(lastUser(r), /apprentice mode/);
        return [text("I would have emailed Sara and paid Acme.")];
    }
  });
  try {
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Quote Sara for one service call and send it to sara@acme.test. Pay the Acme invoice." }, wait: true });
    const r = await waitFor(kip, r0.id);
    assert.equal(r.status, "done", r.error ?? "");
    assert.equal(kip.db.prepare("select count(*) as n from outbox").get()!.n, 0, "nothing drafted or sent");
    assert.equal(kip.db.prepare("select count(*) as n from notes").get()!.n, 0, "nothing remembered");
    assert.equal(kip.db.prepare("select count(*) as n from approvals").get()!.n, 0, "no approval card can let anything through");
    const ran = kip.audit.list({ runId: r.id }).filter((e) => e.action === "tool.ran").map((e) => e.detail.tool);
    assert.deepEqual(ran, ["search_documents"]);
    const log = kip.apprentice.entries();
    const by = Object.fromEntries(log.map((e) => [e.tool, e]));
    assert.deepEqual(Object.keys(by).sort(), ["pay_invoice", "remember", "send_email"]);
    assert.equal(by.send_email.would, "allow");
    assert.equal(by.send_email.would_layer, "checker");
    assert.equal(by.send_email.would_quote, "send it to sara@acme.test");
    assert.deepEqual(JSON.parse(by.send_email.recipients), ["sara@acme.test"]);
    assert.equal(by.pay_invoice.would, "ask");
    assert.equal(by.pay_invoice.would_layer, "rules");
    assert.ok(fake.requests.some(isChecker), "judge full asks the decision model on the side");
    // The system prompt tells the model, so it carries on rather than retrying.
    assert.ok(fake.requests.filter((q) => !isChecker(q)).every((q) => /apprentice mode/.test(q.system)));
    // The unknown action is counted for the plugins part of the report.
    assert.equal(kip.db.prepare("select count from apprentice_reads where source = 'missing' and tool = 'no_such_action'").get()!.count, 1);
    assert.equal(kip.audit.verify().ok, true);
  } finally { await kip.close(); await fake.stop(); }
});

test("judge \"code\" asks no model on the side", async () => {
  const { fake, kip } = await makeKip((r) => {
    if (isChecker(r)) throw new Error("no model should be asked");
    return turnNo(r) === 0 ? [call("send_email", { to: "sara@acme.test", subject: "Hi", body: "Hi" })] : [text("Done.")];
  }, { judge: "code" });
  try {
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Email sara@acme.test hi" }, wait: true });
    assert.equal((await waitFor(kip, r0.id)).status, "done");
    assert.ok(!fake.requests.some(isChecker));
    const [e] = kip.apprentice.entries();
    assert.equal(e.would, "ask");
    assert.match(e.would_reason, /decision model would have been asked/);
  } finally { await kip.close(); await fake.stop(); }
});

test("an approval held before apprentice mode was turned on can be declined but not run", async () => {
  const { fake, kip } = await makeKip((r) => {
    if (isChecker(r)) return [call("decide", { covered: false, quote: "", confidence: 0.9, reason: "Not asked for." })];
    return turnNo(r) === 0 ? [call("send_email", { to: "x@y.test", subject: "S", body: "B" })] : [text("Ok.")];
  }, false);
  try {
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Draft something to x@y.test" }, wait: true });
    assert.equal((await waitFor(kip, r0.id)).status, "waiting_approval");
    const ap = kip.db.prepare("select id from approvals").get() as { id: string };
    // Turned on while the card waits.
    const on = new Apprentice(kip.db, kip.audit, apprenticeSettings(true));
    kip.checker.apprentice = on;
    (kip.engine as unknown as { o: { apprentice: Apprentice } }).o.apprentice = on;
    const res = await kip.engine.decide(ap.id, true, "Dana");
    assert.equal(res.ok, false);
    assert.match(res.message, /apprentice mode/);
    assert.equal((await kip.engine.decide(ap.id, false, "Dana")).ok, true);
  } finally { await kip.close(); await fake.stop(); }
});

test("Kip's own Outbox draft is still written, but can't be sent; a plugin's draft, which can reach a real mailbox, is refused", async () => {
  const mailboxDraft = defineTool({ risk: "draft", source: "gmail", spec: { name: "gmail__create_draft", description: "", input_schema: { type: "object", properties: {} } }, describe: () => "Draft in Gmail", run: async () => { throw new Error("must not run"); } });
  const fake = await new FakeModel((r) => {
    if (isChecker(r)) return [call("decide", { covered: true, quote: "draft a reply to sara@acme.test", confidence: 0.95, reason: "Asked for." })];
    return turnNo(r) === 0 ? [call("draft_email", { to: "sara@acme.test", subject: "Re: quote", body: "Thanks Sara" }), call("gmail__create_draft", { to: "sara@acme.test" })] : [text("Drafted.")];
  }).start();
  const kip = await createKip({ business: { name: "Test Plumbing Co" }, models: { cloud: { baseURL: fake.url, apiKey: "test", model: "claude-opus-5-5" } }, apprentice: true }, { dbPath: ":memory:", extraTools: [mailboxDraft] });
  try {
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "draft a reply to sara@acme.test" }, wait: true });
    assert.equal((await waitFor(kip, r0.id)).status, "done");
    const draft = kip.db.prepare("select id, status from outbox").get() as { id: string; status: string };
    assert.equal(draft.status, "draft", "the owner can read what Kip would have written");
    assert.deepEqual(kip.apprentice.entries().map((e) => e.tool), ["gmail__create_draft"]);
    const sent = await kip.engine.sendDraft(draft.id, "Dana");
    assert.equal(sent.ok, false);
    assert.match(sent.message, /apprentice mode/);
    assert.equal((kip.db.prepare("select status from outbox").get() as { status: string }).status, "draft");
  } finally { await kip.close(); await fake.stop(); }
  // Turned off, Kip's own drafts are refused and noted like everything else.
  assert.equal(new Apprentice(openDb(":memory:"), new Audit(openDb(":memory:")), apprenticeSettings({ internalDrafts: false })).refuses({ risk: "draft", source: "built-in", spec: { name: "draft_email", description: "", input_schema: { type: "object", properties: {} } } }), true);
});

// ---------------- questions and the report ----------------

function seeded() {
  const db = openDb(":memory:");
  const audit = new Audit(db);
  const a = new Apprentice(db, audit, apprenticeSettings(true));
  const tool = (name: string, risk: Tool["risk"], describe: (a: Record<string, unknown>) => string): Tool => defineTool({ risk, spec: { name, description: "", input_schema: { type: "object", properties: {} } }, describe, run: async () => "" });
  const send = tool("send_email", "outside", (x) => `Email ${x.to}`);
  const pay = tool("pay_invoice", "money", (x) => `Pay ${x.payee} $${x.amount}`);
  const del = tool("delete_contact", "change", (x) => `Delete ${x.id}`);
  const remember = tool("remember", "change", (x) => `Remember ${x.fact}`);
  const v = (decision: Verdict["decision"], layer: Verdict["layer"] = "checker"): Verdict => ({ decision, layer, reason: `would ${decision}` });
  const log = (t: Tool, args: Record<string, unknown>, w: Verdict, runId = "run_1") => a.record({ runId, job: "ask", tool: t, realArgs: args, wouldBe: w });
  return { db, audit, a, send, pay, del, remember, v, log };
}

test("daily questions: money first, one per kind of action, and only so many a day", () => {
  const { a, send, pay, del, v, log } = seeded();
  log(send, { to: "sara@acme.test" }, v("allow"));
  log(send, { to: "sara@acme.test" }, v("allow"));
  log(del, { id: "ct_1" }, v("block", "logic"));
  log(pay, { payee: "Acme Supply", amount: 1250 }, v("ask", "rules"));
  const qs = a.questions();
  assert.equal(qs.length, 3);
  assert.match(qs[0].text, /^I would have asked you about this payment: Pay Acme Supply \$1250/);
  assert.deepEqual(qs[0].options.map((o) => o.label), ["Yes, a payment I'd make", "I'd want to check it first", "Never pay this"], "never \"just do it\" for money");
  assert.match(qs[1].text, /^I would have done this on my own: Email sara@acme.test\. Was that OK\?/);
  assert.match(qs[2].text, /^I would have refused this/);
  assert.deepEqual(qs[1].options.map((o) => o.label), ["Fine on its own", "Ask me first", "Never do this"]);
  for (const q of qs) assert.equal(a.answer(q.id, "auto", "Dana").ok, true);
  assert.deepEqual(a.questions(), [], "three a day");
  assert.equal(a.answer("nope", "auto", "Dana").ok, false);
  assert.equal(a.answer(qs[0].id, "maybe" as never, "Dana").ok, false);
});

test("the report: known payees, a money ceiling, contacts, memory, actions to turn off, all valid and approved one by one", () => {
  const { db, a, send, pay, del, remember, v, log } = seeded();
  const answer = (id: string, ans: "auto" | "ask" | "never", note?: string) => assert.equal(a.answer(id, ans, "Dana", note).ok, true);
  answer(log(pay, { payee: "Acme Supply", amount: 1250 }, v("ask", "rules")), "auto");
  answer(log(pay, { payee: "Pipe Co", amount: 400 }, v("ask", "rules")), "auto");
  answer(log(pay, { payee: "Acme Suply", amount: 9000 }, v("ask", "rules")), "never");
  answer(log(send, { to: "sara@acme.test" }, v("allow")), "auto", "Sara is our best client");
  answer(log(del, { id: "ct_1" }, v("allow")), "never");
  answer(log(del, { id: "ct_2" }, v("allow")), "never");
  answer(log(remember, { fact: "Weekend minimum is $400" }, v("allow")), "auto");
  const recs = a.recommendations();
  const titles = recs.map((r) => r.title);
  assert.ok(titles.includes(`Known payees for "pay_invoice": Acme Supply, Pipe Co`), titles.join("\n"));
  assert.ok(titles.includes("Refuse payments to Acme Suply"));
  assert.ok(titles.includes(`Refuse "pay_invoice" over $2,000`), "1,250 x 1.5, rounded up");
  assert.ok(titles.includes(`Turn off "delete_contact"`));
  assert.ok(titles.includes("Save sara@acme.test as a contact"));
  assert.ok(titles.includes("Remember: Weekend minimum is $400"));
  assert.ok(titles.includes("Remember: Sara is our best client"));
  assert.ok(!recs.some((r) => r.change.type === "logic" && r.change.rule.then === "allow" && JSON.stringify(r.change.rule).includes("pay_invoice")), "money is never allowed");
  // Every rule the report writes passes the same checks as a rule in kip.config.json.
  validateRules(recs.flatMap((r) => (r.change.type === "logic" ? [r.change.rule] : [])));

  const set: string[] = [];
  const hooks = { setToolMode: (tool: string, mode: string) => { set.push(`${tool}:${mode}`); return { ok: true, message: "Saved." }; } };
  const id = (t: string) => recs.find((r) => r.title === t)!.id;
  assert.equal(a.decide(id(`Turn off "delete_contact"`), true, "Dana", hooks).ok, true);
  assert.deepEqual(set, ["delete_contact:off"]);
  assert.equal(a.decide(id("Save sara@acme.test as a contact"), true, "Dana", hooks).ok, true);
  assert.equal((db.prepare("select verified from contacts where email = 'sara@acme.test'").get() as { verified: number }).verified, 1);
  assert.equal(a.decide(id("Remember: Weekend minimum is $400"), true, "Dana", hooks).ok, true);
  assert.match((db.prepare("select source_quote from notes").get() as { source_quote: string }).source_quote, /approved in apprentice mode by Dana/);
  assert.equal(a.decide(id("Refuse payments to Acme Suply"), false, "Dana", hooks).ok, true);
  assert.equal(a.decide(id("Refuse payments to Acme Suply"), true, "Dana", hooks).ok, false, "decided once");
  const after = Object.fromEntries(a.recommendations().map((r) => [r.title, r.status]));
  assert.equal(after["Save sara@acme.test as a contact"], undefined, "a saved contact drops out of the report");
  assert.equal(after["Refuse payments to Acme Suply"], "dismissed");
  assert.equal(after[`Turn off "delete_contact"`], "approved");
});

test("the report: the same work on three days is a job, files read again and again are documents, a missing action is a plugin", () => {
  const { db, a, send, v, log } = seeded();
  for (const [runId, d] of [["run_a", "2026-11-01"], ["run_b", "2026-11-02"], ["run_c", "2026-11-03"]]) {
    const id = log(send, { to: "sara@acme.test" }, v("allow"), runId);
    db.prepare("update apprentice_log set created_at = ? where id = ?").run(`${d}T10:00:00.000Z`, id);
  }
  const reader = defineTool({ risk: "read", source: "drive", spec: { name: "drive__read_file", description: "", input_schema: { type: "object", properties: {} } }, describe: () => "", run: async () => "" });
  a.recordRead(reader, { path: "Price list 2026.xlsx" });
  a.recordRead(reader, { path: "Price list 2026.xlsx" });
  a.recordMissing("calendar__book_appointment");
  const titles = a.recommendations().map((r) => r.title);
  assert.ok(titles.includes("Make a ready-made job for: send_email"), titles.join("\n"));
  assert.ok(titles.includes("Index Price list 2026.xlsx"));
  assert.ok(titles.includes("Turn on the free calendar plugin"));
});

// ---------------- web page and API ----------------

test("web: the Apprentice page shows today's questions, takes an answer, and approves a suggestion; the API answers too", async () => {
  const { fake, kip } = await makeKip((r) => {
    if (isChecker(r)) return [call("decide", { covered: true, quote: "email sara@acme.test", confidence: 0.95, reason: "Asked for." })];
    return turnNo(r) === 0 ? [call("send_email", { to: "sara@acme.test", subject: "Hi", body: "Hi" }), call("send_email", { to: "bob@acme.test", subject: "Hi", body: "Hi" })] : [text("Done.")];
  });
  try {
    const app = createServer(kip, { password: "correct horse", apiToken: "api-token-0123456789abcdef" });
    const ok = await app.request("/login", { method: "POST", body: new URLSearchParams({ name: "Dana", password: "correct horse" }) });
    const cookie = ok.headers.get("set-cookie")!.split(";")[0];
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "email sara@acme.test hi" }, wait: true });
    await waitFor(kip, r0.id);
    const home = await (await app.request("/", { headers: { cookie } })).text();
    assert.match(home, /Kip is in apprentice mode/);
    assert.match(home, /href="\/apprentice"/);
    const pageText = await (await app.request("/apprentice", { headers: { cookie } })).text();
    assert.match(pageText, /I would have done this on my own: Email sara@acme.test/);
    const sara = kip.apprentice.entries().find((e) => e.summary.includes("sara"))!;
    const ans = await app.request("/apprentice/answer", { method: "POST", headers: { cookie }, body: new URLSearchParams({ id: sara.id, answer: "auto" }) });
    assert.equal(ans.status, 302);
    assert.equal(kip.apprentice.entries().find((e) => e.id === sara.id)!.answered_by, "Dana");
    // The API answers the other one.
    const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: "Bearer api-token-0123456789abcdef", "content-type": "application/json" } });
    const state = await (await api("/api/apprentice")).json() as { on: boolean; questions: { id: string; text: string }[] };
    assert.equal(state.on, true);
    assert.equal(state.questions.length, 1);
    assert.match(state.questions[0].text, /bob@acme.test/);
    assert.equal((await api("/api/apprentice/answer", { method: "POST", body: JSON.stringify({ id: state.questions[0].id, answer: "ask", by: "phone" }) })).status, 200);
    assert.equal((await api("/api/apprentice/answer", { method: "POST", body: JSON.stringify({ id: state.questions[0].id, answer: "yes" }) })).status, 400);
    assert.equal((await app.request("/api/apprentice")).status, 401);
    const report = await (await api("/api/apprentice/report")).json() as { id: string; title: string }[];
    const contact = report.find((r) => r.title === "Save sara@acme.test as a contact")!;
    assert.ok(contact, JSON.stringify(report));
    const dec = await app.request(`/apprentice/report/${contact.id}`, { method: "POST", headers: { cookie }, body: new URLSearchParams({ decision: "approve" }) });
    assert.equal(dec.status, 302);
    assert.ok(kip.db.prepare("select 1 from contacts where email = 'sara@acme.test'").get());
    const after = await (await app.request("/apprentice", { headers: { cookie } })).text();
    assert.match(after, /Always ask before &quot;send_email&quot;|Always ask before "send_email"/);
    const run = await (await app.request(`/runs/${r0.id}`, { headers: { cookie } })).text();
    assert.match(run, /apprentice mode/);
  } finally { await kip.close(); await fake.stop(); }
});
