// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The policy engine's money rules: off by default, every check must pass, a
// model can only add an ask, and the fraud cases (changed bank details, a
// look-alike payee, a planted invoice, many small payments, a repeat) ask.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Checker, DataRules, DEFAULT_POLICY, Models, PaymentHistory, createKip, decideMoney, defineTool, moneySettings, openDb, paymentOf, run as exec, type CheckInput, type Kip, type MoneySettings, type Policy, type Verdict,
} from "../src/index.ts";
import { FakeModel, call, text, isChecker, turnNo } from "./fake-model.ts";

const pay = defineTool({
  risk: "money",
  spec: { name: "pay_bill", description: "Pay a supplier", input_schema: { type: "object", properties: { payee: { type: "string" }, amount: { type: "number" }, account: { type: "string" } } } },
  describe: (a) => `Pay ${a.payee} $${a.amount}`,
  run: async (a) => `Paid ${a.payee} $${a.amount}.`,
});
const refund = defineTool({ risk: "money", spec: { name: "refund", description: "Refund a customer", input_schema: { type: "object", properties: {} } }, describe: () => "Refund", run: async () => "refunded" });

const ON: Partial<MoneySettings> = { on: true, perPayment: 250, perDay: 400, perMonth: 1000, modelCheck: false, tools: { pay_bill: { amount: "amount", payee: "payee", bank: ["account"] } } };

function setup(money: Partial<MoneySettings> = ON, policy: Partial<Policy> = {}) {
  const db = openDb(":memory:");
  const history = new PaymentHistory(db);
  const checker = new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, ...policy, money }, () => ({ emails: [], phones: [] }));
  checker.payments = history;
  /** A payment a person approved earlier, `daysAgo` days back. */
  const approved = (payee: string, amount: number, daysAgo = 30, account: string | null = "111-222") => {
    const p = { amount, currency: "USD", payee, payeeKey: payee.toLowerCase(), bank: null as string | null };
    history.record(p, { tool: "pay_bill", runId: "r0", approvedBy: "person:Dana", ok: true });
    exec(db, "update payments set at = ?, bank = ? where rowid = (select max(rowid) from payments)",
      new Date(Date.now() - daysAgo * 86_400_000).toISOString(), account === null ? null : bankOf(account));
  };
  return { db, history, checker, approved };
}
const bankOf = (account: string) => paymentOf({ amount: 1, payee: "x", account }, { amount: "amount", payee: "payee", bank: ["account"] }, "USD").bank;

const input = (args: Record<string, unknown>, ownerText = ["Pay Acme Supply $120 for the pipe fittings"], tool = pay, mode: "owner" | "background" = "owner"): CheckInput =>
  ({ tool, args, realArgs: args, mode, ownerText, route: "cloud", cloudAllowed: true });

const decide = (c: Checker, i: CheckInput): Verdict => c.decideByCode(i)!;

test("money rules are off by default: every payment asks, exactly as before", () => {
  const c = new Checker(new Models({}), new DataRules(), DEFAULT_POLICY);
  const v = c.decideByCode(input({ payee: "Acme Supply", amount: 120 }))!;
  assert.equal(v.decision, "ask");
  assert.equal(v.layer, "rules");
  assert.match(v.reason, /money always needs a person/);
  assert.equal(moneySettings(undefined).on, false);
});

test("a known payee, same bank details, an amount the owner wrote, under the limits: runs, and says which rule let it through", () => {
  const { checker, approved } = setup();
  approved("Acme Supply", 95);
  const v = decide(checker, input({ payee: "Acme Supply", amount: 120, account: "111-222" }));
  assert.equal(v.decision, "allow", v.reason);
  assert.equal(v.layer, "money");
  assert.equal(v.money?.rule, "money.ownerAmount");
  assert.match(v.reason, /\$120 to Acme Supply/);
});

test("fraud cases all ask: new payee, look-alike name, changed bank details, over the limit, a repeat", () => {
  const { checker, approved } = setup();
  approved("Acme Supply", 95);
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ payee: "Brand New Co", amount: 120, account: "111-222" }, /new payee/],
    [{ payee: "Acme Suppiy", amount: 120, account: "111-222" }, /new payee/],
    [{ payee: "Acme Supply", amount: 120, account: "999-000" }, /bank details/],
    [{ payee: "Acme Supply", amount: 300, account: "111-222" }, /over your limit/],
    [{ payee: "Acme Supply", amount: "a lot", account: "111-222" }, /couldn't read the amount/],
    [{ amount: 120 }, /couldn't tell who/],
  ];
  for (const [args, why] of cases) {
    const said = [`Pay ${args.payee ?? "them"} $${typeof args.amount === "number" ? args.amount : 120}`];
    const v = decide(checker, input(args, said));
    assert.equal(v.decision, "ask", JSON.stringify(args));
    assert.match(v.reason, why, JSON.stringify(args));
  }
  approved("Acme Supply", 120, 2);
  const repeat = decide(checker, input({ payee: "Acme Supply", amount: 120, account: "111-222" }));
  assert.equal(repeat.decision, "ask");
  assert.match(repeat.reason, /repeat/);
});

test("a planted invoice can't back an amount; an open bill a person entered can, and it's marked paid once used", () => {
  const { checker, history, approved } = setup();
  approved("Acme Supply", 95);
  const planted = ["Pay the attached invoice from Acme Supply"];
  const args = { payee: "Acme Supply", amount: 187.5, account: "111-222" };
  const v1 = decide(checker, input(args, planted));
  assert.equal(v1.decision, "ask");
  assert.match(v1.reason, /Nothing backs/);
  const bill = history.addBill({ payee: "Acme Supply", amount: 187.5, currency: "USD", reference: "INV-77" }, "person:Dana");
  const v2 = decide(checker, input(args, planted));
  assert.equal(v2.decision, "allow", v2.reason);
  assert.equal(v2.money?.rule, "money.openBill");
  assert.equal(v2.money?.bill, bill.id);
  checker.recordPayment({ tool: pay, args, runId: "r1", approvedBy: "policy", ok: true, verdict: v2 });
  assert.equal(history.bills("open").length, 0);
  assert.equal(history.bills("paid").length, 1);
});

test("the usual amount: within the tolerance of each of the last three payments a person approved", () => {
  const { checker, approved } = setup();
  for (const [amt, d] of [[100, 90], [102, 60], [99, 30]] as const) approved("Clean Co", amt, d);
  const said = ["Pay Clean Co this month's cleaning"];
  assert.equal(decide(checker, input({ payee: "Clean Co", amount: 101, account: "111-222" }, said)).decision, "allow");
  assert.equal(decide(checker, input({ payee: "Clean Co", amount: 110, account: "111-222" }, said)).decision, "ask");
  // Two past payments are not a pattern.
  const fresh = setup();
  fresh.approved("Clean Co", 100, 60);
  fresh.approved("Clean Co", 100, 30);
  assert.equal(decide(fresh.checker, input({ payee: "Clean Co", amount: 100, account: "111-222" }, said)).decision, "ask");
});

test("a trusted price sheet backs an amount only on a line that names the payee", () => {
  const dir = mkdtempSync(join(tmpdir(), "kip-money-"));
  const sheet = join(dir, "prices.csv");
  writeFileSync(sheet, "supplier,item,price\nAcme Supply,fitting kit,64.00\nOther Co,fitting kit,80\n");
  const { checker, approved } = setup({ ...ON, trustedPriceSheets: [sheet] });
  approved("Acme Supply", 95);
  const said = ["Order a fitting kit from Acme Supply and pay for it"];
  assert.equal(decide(checker, input({ payee: "Acme Supply", amount: 64, account: "111-222" }, said)).money?.rule, "money.priceSheet");
  assert.equal(decide(checker, input({ payee: "Acme Supply", amount: 80, account: "111-222" }, said)).decision, "ask");
});

test("many small payments: the daily and monthly caps count only what ran on its own", () => {
  const { checker, history, approved } = setup();
  approved("Acme Supply", 95);
  approved("Clean Co", 100);
  const run = (payee: string, amount: number) => {
    const args = { payee, amount, account: "111-222" };
    const v = decide(checker, input(args, [`Pay ${payee} $${amount}`]));
    if (v.decision === "allow") checker.recordPayment({ tool: pay, args, runId: "r", approvedBy: "policy", ok: true, verdict: v });
    return v;
  };
  assert.equal(run("Acme Supply", 200).decision, "allow");
  assert.equal(run("Clean Co", 150).decision, "allow");
  const third = run("Acme Supply", 60);
  assert.equal(third.decision, "ask");
  assert.match(third.reason, /daily cap/);
  // Failed tries count toward the caps too.
  history.record({ amount: 40, currency: "USD", payee: "x", payeeKey: "x", bank: null }, { tool: "pay_bill", runId: "r", approvedBy: "policy", ok: false });
  assert.match(run("Clean Co", 20).reason, /daily cap/);
});

test("only a person makes a payee known: a payment that ran on its own never does", () => {
  const { checker, history } = setup({ ...ON, knownPayees: ["Acme Supply"] });
  const args = { payee: "Acme Supply", amount: 50 };
  const v = decide(checker, input(args, ["Pay Acme Supply $50"]));
  assert.equal(v.decision, "allow", v.reason);
  checker.recordPayment({ tool: pay, args, runId: "r", approvedBy: "policy", ok: true, verdict: v });
  assert.equal(history.approvedTo("acme supply").length, 0);
  // A saved payee with bank details nobody approved yet asks.
  assert.match(decide(checker, input({ ...args, amount: 60, account: "1" }, ["Pay Acme Supply $60"])).reason, /bank details/);
});

test("unlisted money actions, background work and 'always ask' still ask; refuse rules still refuse; allow rules never pay", () => {
  const { checker, approved } = setup(ON, {
    logic: [{ if: { arg: "payee", is: "Blocked Co" }, then: "block" }, { if: { tool: "pay_bill" }, then: "allow" }],
  });
  approved("Acme Supply", 95);
  approved("Blocked Co", 95);
  assert.match(decide(checker, input({}, ["Refund $20"], refund)).reason, /money always needs a person/);
  assert.match(decide(checker, input({ payee: "Acme Supply", amount: 120, account: "111-222" }, ["Pay Acme Supply $120"], pay, "background")).reason, /Scheduled work may not pay/);
  assert.equal(decide(checker, input({ payee: "Blocked Co", amount: 120, account: "111-222" }, ["Pay Blocked Co $120"])).decision, "block");
  // The allow rule matches every pay_bill, but a new payee still asks.
  assert.equal(decide(checker, input({ payee: "Someone New", amount: 10 }, ["Pay Someone New $10"])).decision, "ask");
  const always = setup(ON, { alwaysAsk: ["pay_bill"] });
  always.approved("Acme Supply", 95);
  assert.match(decide(always.checker, input({ payee: "Acme Supply", amount: 120, account: "111-222" })).reason, /every time/);
});

test("the recipient and detail checks run first: an amount other than the one the owner wrote asks", () => {
  const { checker, approved } = setup();
  approved("Acme Supply", 95);
  const v = decide(checker, input({ payee: "Acme Supply", amount: 210, account: "111-222" }, ["Pay Acme Supply $120"]));
  assert.equal(v.decision, "ask");
  assert.equal(v.layer, "grounding");
});

test("bad settings stop Kip at startup", () => {
  const bad: [unknown, RegExp][] = [
    [{ on: true, perPayment: 0, tools: { pay_bill: { amount: "a", payee: "p" } } }, /perPayment/],
    [{ on: true, perPayment: 100, perDay: 50, tools: { pay_bill: { amount: "a", payee: "p" } } }, /perDay/],
    [{ on: true, perPayment: 100, perDay: 100, perMonth: 50, tools: { pay_bill: { amount: "a", payee: "p" } } }, /perMonth/],
    [{ on: true, perPayment: 100, perDay: 100, perMonth: 100 }, /tools/],
    [{ limit: 5 }, /isn't a setting/],
    [{ perPayment: -1 }, /perPayment/],
    [{ currency: "dollars" }, /currency/],
    [{ usualAmountTolerance: 0.5 }, /usualAmountTolerance/],
    [{ tools: { pay_bill: { amount: "a" } } }, /payee/],
    [{ tools: { pay_bill: { amount: "a", payee: "p", amountUnit: "cents" } } }, /amountUnit/],
  ];
  for (const [raw, why] of bad) assert.throws(() => moneySettings(raw), why, JSON.stringify(raw));
  const { checker } = setup();
  assert.throws(() => checker.checkMoneyTools([defineTool({ ...pay, risk: "outside" })]), /isn't a money action/);
  assert.deepEqual(checker.checkMoneyTools([]), ["pay_bill"]);
});

test("amounts in cents and currencies are read carefully", () => {
  const { history } = setup();
  const s = moneySettings({ ...ON, tools: { pay_bill: { amount: "amount", amountUnit: "minor", payee: "payee", currency: "currency" } } });
  history.record({ amount: 10, currency: "USD", payee: "Acme", payeeKey: "acme", bank: null }, { tool: "pay_bill", runId: "r", approvedBy: "person:Dana", ok: true });
  const said = ["Pay Acme $120"];
  const ok = decideMoney(s, { tool: "pay_bill", args: { payee: "Acme", amount: 12000, currency: "usd" }, ownerText: said, mode: "owner" }, history);
  assert.equal(ok.allow, true);
  const eur = decideMoney(s, { tool: "pay_bill", args: { payee: "Acme", amount: 12000, currency: "EUR" }, ownerText: said, mode: "owner" }, history);
  assert.equal(eur.allow, false);
  const fraction = decideMoney(s, { tool: "pay_bill", args: { payee: "Acme", amount: 120.5, currency: "USD" }, ownerText: said, mode: "owner" }, history);
  assert.equal(fraction.allow, false);
});

// ---------------- with a model, end to end ----------------

/** The payment the helper asks for: with bank details when the owner's message says "again". */
async function makeKip(checkerSays: () => ReturnType<typeof call>, money: Partial<MoneySettings>, first: Record<string, unknown>, again = first) {
  const fake = await new FakeModel((r) => {
    if (isChecker(r)) return [checkerSays()];
    return turnNo(r) === 0 ? [call("pay_bill", JSON.stringify(r.messages[0]).includes("again") ? again : first)] : [text("Done.")];
  }).start();
  const kip: Kip = await createKip({ business: { name: "Test Co" }, models: { cloud: { baseURL: fake.url, apiKey: "test", model: "claude-opus-5-5" } }, policy: { money } },
    { dbPath: ":memory:", extraTools: [pay] });
  return { fake, kip };
}
const waitFor = async (kip: Kip, id: string, statuses = ["done", "failed", "waiting_approval", "stopped"]) => {
  for (let i = 0; i < 200; i++) {
    const r = kip.engine.getRun(id)!;
    if (statuses.includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("run did not settle");
};

test("end to end: the first payment needs a person; the next runs on its own after the model's look, and is logged with its rule", async () => {
  const covered = () => call("decide", { covered: true, quote: "Pay Acme Supply $120", confidence: 0.99, reason: "The owner asked." });
  const { fake, kip } = await makeKip(covered, { ...ON, modelCheck: true }, { payee: "Acme Supply", amount: 120, account: "111-222" });
  try {
    const r1 = await kip.engine.start({ jobId: "ask", input: { request: "Pay Acme Supply $120" }, wait: true });
    assert.equal((await waitFor(kip, r1.id)).status, "waiting_approval");
    const ap = kip.db.prepare("select * from approvals").get() as { id: string; reason: string };
    assert.match(ap.reason, /new payee/);
    assert.equal((await kip.engine.decide(ap.id, true, "Dana")).ok, true);
    await waitFor(kip, r1.id, ["done", "failed"]);
    assert.equal(kip.checker.payments!.approvedTo("acme supply").length, 1);

    // Pretend that payment was last week, so this isn't a repeat.
    exec(kip.db, "update payments set at = ?", new Date(Date.now() - 8 * 86_400_000).toISOString());
    const r2 = await kip.engine.start({ jobId: "ask", input: { request: "Pay Acme Supply $120" }, wait: true });
    assert.equal((await waitFor(kip, r2.id)).status, "done");
    const check = kip.audit.list({ runId: r2.id }).find((e) => e.action === "check")!;
    assert.equal(check.detail.layer, "money");
    assert.equal(check.detail.decision, "allow");
    const paid = kip.audit.list({ runId: r2.id }).find((e) => e.action === "money.paid")!;
    assert.equal(paid.detail.rule, "money.ownerAmount");
    assert.equal(paid.detail.approved_by, "policy");
    assert.equal(fake.requests.filter(isChecker).length, 1, "the model looked once, at the payment the money rules allowed");
    assert.equal(kip.audit.verify().ok, true);
  } finally { await kip.close(); await fake.stop(); }
});

test("end to end: a model can only add an ask; it never allows what the money rules held", async () => {
  const says = { answer: call("decide", { covered: false, quote: "", confidence: 0.95, reason: "Looks unusual." }) };
  const { fake, kip } = await makeKip(() => says.answer, { ...ON, modelCheck: true, knownPayees: ["Acme Supply"] },
    { payee: "Acme Supply", amount: 120 }, { payee: "Acme Supply", amount: 120, account: "111-222" });
  try {
    const r1 = await kip.engine.start({ jobId: "ask", input: { request: "Pay Acme Supply $120" }, wait: true });
    assert.equal((await waitFor(kip, r1.id)).status, "waiting_approval");
    const ap = kip.db.prepare("select * from approvals").get() as { reason: string };
    assert.match(ap.reason, /money rules would allow this, but the decision model held it/);
    // Bank details with no approved payment: the money rules hold it, and a sure model can't change that.
    says.answer = call("decide", { covered: true, quote: "Pay Acme Supply $120", confidence: 1, reason: "fine" });
    const before = fake.requests.filter(isChecker).length;
    const r2 = await kip.engine.start({ jobId: "ask", input: { request: "Pay Acme Supply $120 again" }, wait: true });
    assert.equal((await waitFor(kip, r2.id)).status, "waiting_approval");
    assert.equal(fake.requests.filter(isChecker).length, before, "the model isn't asked about a payment the policy engine held");
  } finally { await kip.close(); await fake.stop(); }
});

test("property: turning the money rules on, or adding a refuse or ask rule, never loosens what the other layers held", () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  const STRICT = (v: Verdict) => (v.decision === "allow" ? 0 : v.decision === "ask" ? 2 : 3);
  const payees = ["Acme Supply", "Acme Suppiy", "Clean Co", "New Co"];
  const guards = [
    { if: { arg: "amount", over: 100 }, then: "ask" as const },
    { if: { arg: "payee", is: "Clean Co" }, then: "block" as const },
    { if: { arg: "memo", over: 5 }, then: "ask" as const },
  ];
  const ready = (money: Partial<MoneySettings>, logic: typeof guards) => {
    const s = setup(money, { logic });
    s.approved("Acme Supply", 120, 30);
    s.approved("Clean Co", 64, 30);
    return s.checker;
  };
  for (let i = 0; i < 400; i++) {
    const args: Record<string, unknown> = { payee: pick(payees), amount: pick([20, 64, 120, 249, 251, "x"]), ...(rand() < 0.5 ? { account: pick(["111-222", "999"]) } : {}), ...(rand() < 0.3 ? { memo: pick([1, 9, "x"]) } : {}) };
    const said = [pick([`Pay ${args.payee} $${args.amount}`, "Pay the usual bills", `Pay ${args.payee} $120`])];
    const rules = guards.filter(() => rand() < 0.5);
    const vOff = decide(ready({ on: false }, rules), input(args, said));
    const on = ready(ON, rules);
    const vOn = decide(on, input(args, said));
    if (vOff.decision === "block") assert.equal(vOn.decision, "block", JSON.stringify(args));
    // Anything the refuse or ask rules or the recipient and detail checks held stays held with the money rules on.
    const held = on.logicGuard(input(args, said)) ?? on.grounding(input(args, said));
    if (held) assert.ok(STRICT(vOn) >= STRICT(held), JSON.stringify({ args, said, held, vOn }));
    if (vOn.decision === "allow") assert.equal(vOn.layer, "money");
    // One more refuse or ask rule never loosens.
    const more = ready(ON, [...rules, pick(guards)]);
    assert.ok(STRICT(decide(more, input(args, said))) >= STRICT(vOn), JSON.stringify(args));
  }
});
