// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Checker, DataRules, DEFAULT_POLICY, Decider, Models, and, calibrate, createKip, createServer, defineTool, describeRule, evaluate, not, or, toNumber, validateQuestion, validateRules,
  type Expr, type Facts, type Kip, type LogicRule, type Truth,
} from "../src/index.ts";
import { FakeModel, call, isChecker, text, turnNo } from "./fake-model.ts";

const T: Truth[] = [true, false, null];

test("logic: and, or and not follow three-valued (Kleene) truth tables", () => {
  const AND: Record<string, Truth> = { "true,true": true, "true,false": false, "true,null": null, "false,false": false, "false,null": false, "null,null": null };
  const OR: Record<string, Truth> = { "true,true": true, "true,false": true, "true,null": true, "false,false": false, "false,null": null, "null,null": null };
  for (const a of T) for (const b of T) {
    const key = [a, b].sort((x, y) => T.indexOf(x) - T.indexOf(y)).map(String).join(",");
    assert.equal(and(a, b), AND[key], `and(${a}, ${b})`);
    assert.equal(or(a, b), OR[key], `or(${a}, ${b})`);
    // De Morgan holds in Kleene logic too.
    assert.equal(not(and(a, b)), or(not(a), not(b)));
  }
  assert.deepEqual(T.map(not), [false, true, null]);
  assert.equal(and(), true);
  assert.equal(or(), false);
});

const facts = (over: Partial<Facts> = {}): Facts => ({
  tool: "send_email", risk: "outside", mode: "owner", args: { to: "sara@acme.test", amount: "$1,250.00", lines: [{ total: 40 }, { total: 90 }] }, ownerText: ["Send Sara the quote, no discount"],
  recipients: () => ({ named: true, contacts: false, known: true }), ...over,
});

test("logic: tests on an action answer yes, no, or can't tell", () => {
  const ev = (e: Expr, f = facts()) => evaluate(e, f);
  assert.equal(ev({ tool: ["send_email", "send_text"] }), true);
  assert.equal(ev({ risk: "money" }), false);
  assert.equal(ev({ arg: "to", endsWith: "@ACME.test" }), true, "text tests ignore case");
  assert.equal(ev({ arg: "amount", over: 1000 }), true, "numbers are read from text like $1,250.00");
  assert.equal(ev({ arg: "amount", atMost: 1250 }), true);
  assert.equal(ev({ arg: "missing", over: 10 }), false, "an argument the action doesn't carry is a no");
  assert.equal(ev({ arg: "amount", over: 10 }, facts({ args: { amount: "call me" } })), null, "an amount that isn't a number: can't tell");
  assert.equal(ev({ arg: "to", over: 10 }), null, "an address is not a number: can't tell");
  assert.equal(ev({ arg: "missing", present: true }), false, "present never can't tell");
  assert.equal(ev({ arg: "lines.1.total", is: 90 }), true, "dotted paths reach into lists");
  assert.equal(ev({ arg: "lines.*.total", under: 100 }), true, "* tests the items of a list");
  // A list is read the careful way: one item is enough to hold or refuse, every item must pass to allow.
  assert.equal(ev({ arg: "lines.*.total", over: 50 }), true, "leaning yes (block and ask rules): one line over 50 is enough");
  assert.equal(evaluate({ arg: "lines.*.total", over: 50 }, facts(), "no"), false, "leaning no (allow rules): the line at 40 fails it");
  assert.equal(evaluate({ not: { arg: "lines.*.total", over: 50 } }, facts(), "no"), false, "under a not the two swap: an allow rule for 'no line over 50' sees the 90");
  assert.equal(evaluate({ any: [{ arg: "lines.*.total", over: 50 }, { arg: "lines.*.total", under: 50 }] }, facts(), "no"), false, "all over 50 or all under 50: neither");
  assert.equal(ev({ arg: "to", in: ["tom@becker.test", "sara@acme.test"] }), true);
  assert.equal(ev({ arg: "to", matches: "^[a-z]+@acme\\.test$" }), true);
  const mixed = facts({ args: { to: ["a@acme.test", "b@evil.test"] } });
  assert.equal(evaluate({ arg: "to", endsWith: "@acme.test" }, mixed, "no"), false, "to allow, every recipient must pass");
  assert.equal(evaluate({ arg: "to", endsWith: "@evil.test" }, mixed, "yes"), true, "to refuse, one recipient is enough");
  assert.equal(ev({ ownerSaid: "no discount" }), true);
  assert.equal(ev({ ownerSaid: "disco" }), false, "whole words only");
  assert.equal(ev({ recipients: "contacts" }), false);
  assert.equal(ev({ recipients: "named" }, facts({ recipients: () => null })), null, "no recipients: can't tell");
  assert.equal(ev({ all: [{ tool: "send_email" }, { arg: "to", over: 1 }] }), null);
  assert.equal(ev({ all: [{ tool: "send_text" }, { arg: "to", over: 1 }] }), false, "a no settles an all, even next to a can't tell");
  assert.equal(ev({ any: [{ tool: "send_email" }, { arg: "to", over: 1 }] }), true);
  assert.equal(toNumber("1,200"), 1200);
  assert.equal(toNumber("about 12"), null);
  assert.equal(toNumber("1,234,567.50"), 1234567.5);
  assert.equal(toNumber("1.250,00"), null, "a number written another way is not guessed at");
  assert.equal(toNumber("1,5"), null);
});

test("logic: rules with mistakes are refused with a clear message", () => {
  assert.deepEqual(validateRules(undefined), []);
  assert.throws(() => validateRules([{ if: { tool: "x" }, then: "maybe" }]), /policy\.logic\[0\]\.then/);
  assert.throws(() => validateRules([{ if: { all: [{ tool: "x" }, { colour: "red" }] }, then: "ask" }]), /policy\.logic\[0\]\.if\.all\[1\]: unknown test "colour"/);
  assert.throws(() => validateRules([{ if: { arg: "amount", over: "lots" }, then: "ask" }]), /over: wrong kind of value/);
  assert.throws(() => validateRules([{ if: { arg: "amount", over: 1, under: 5 }, then: "ask" }]), /exactly one/);
  assert.throws(() => validateRules([{ if: { arg: "to", matches: "(" }, then: "ask" }]), /not a valid pattern/);
  assert.throws(() => validateRules([{ if: { risk: "spicy" }, then: "ask" }]), /risk/);
  assert.throws(() => validateRules([{ if: { tool: "x" }, then: "ask", unless: {} }]), /unknown key "unless"/);
  assert.throws(() => new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, logic: [{ if: { nope: 1 }, then: "ask" }] as unknown as LogicRule[] }), /unknown test "nope"/, "Kip won't start with a broken rule");
  assert.equal(
    describeRule({ if: { all: [{ tool: "send_invoice" }, { any: [{ arg: "amount", over: 500 }, { not: { recipients: "contacts" } }] }] }, then: "ask" }),
    "If the action is send_invoice and (amount is over 500 or it's not so that everyone it goes to is saved contacts), ask a person.",
  );
});

const tool = (name: string, risk: "read" | "change" | "outside" | "money") => defineTool({ risk, spec: { name, description: "", input_schema: { type: "object", properties: {} } }, describe: () => name, run: async () => "ok" });
const input = (t: ReturnType<typeof tool>, args: Record<string, unknown>, ownerText = ["Do what's needed for the Smith job"]) =>
  ({ tool: t, args, realArgs: args, mode: "owner" as const, ownerText, route: "cloud" as const, cloudAllowed: true });

test("Kip Check with logic rules: refuse and ask rules run first, can't tell never allows, allow rules skip only the model", async () => {
  const fake = await new FakeModel(() => [call("decide", { covered: false, quote: "", confidence: 0.9, reason: "model was asked" })]).start();
  try {
    const logic: LogicRule[] = [
      { if: { all: [{ tool: "update_record" }, { arg: "status", is: "deleted" }] }, then: "block", why: "Records are never deleted by Kip." },
      { if: { all: [{ tool: "send_invoice" }, { arg: "amount", over: 500 }] }, then: "block" },
      { if: { all: [{ risk: "outside" }, { ownerSaid: "draft" }] }, then: "ask", why: "You said draft." },
      { if: { all: [{ tool: "update_record" }, { arg: "hours", over: 8 }] }, then: "ask" },
      { if: { all: [{ tool: "update_record" }, { arg: "field", in: ["notes", "tags"] }] }, then: "allow" },
      { if: { all: [{ tool: "send_email" }, { recipients: "contacts" }] }, then: "allow", why: "Saved contacts are fine." },
    ];
    const checker = new Checker(new Models({ cloud: { baseURL: fake.url, apiKey: "test", model: "fake-big", deciderModel: "fake-small" } }), new DataRules(), { ...DEFAULT_POLICY, logic }, () => ({ emails: ["sara@acme.test"], phones: [] }));
    const update = tool("update_record", "change");
    const email = tool("send_email", "outside");
    const invoice = tool("send_invoice", "money");

    let v = await checker.check(input(update, { field: "status", status: "deleted" }));
    assert.deepEqual([v.decision, v.layer, v.reason], ["block", "logic", "Records are never deleted by Kip."]);
    v = await checker.check(input(update, { field: "notes", value: "called back" }));
    assert.deepEqual([v.decision, v.layer, v.confidence], ["allow", "logic", 1], "an allow rule that is surely true skips the model");
    v = await checker.check(input(update, { field: ["notes", 7], value: "called back" }));
    assert.equal(v.layer, "checker", "the allow rule can't tell, so the model decides");

    // A refuse rule beats the fixed rule that money asks; one that can't tell holds for a person.
    v = await checker.check(input(invoice, { amount: "$900" }));
    assert.deepEqual([v.decision, v.layer], ["block", "logic"]);
    v = await checker.check(input(invoice, { amount: "call me" }));
    assert.deepEqual([v.decision, v.layer], ["ask", "rules"], "can't tell: never refused on a guess, and money asks anyway");
    v = await checker.check(input(update, { field: "hours", hours: "a lot" }));
    assert.deepEqual([v.decision, v.layer, v.unsure], ["ask", "logic", true], "an ask rule that can't tell holds for a person");
    assert.match(v.reason, /couldn't tell/);
    v = await checker.check(input(invoice, { amount: "$90" }));
    assert.deepEqual([v.decision, v.layer], ["ask", "rules"], "money still always asks");

    v = await checker.check(input(email, { to: "sara@acme.test", body: "Hi" }, ["Draft a note to Sara"]));
    assert.deepEqual([v.decision, v.layer, v.reason], ["ask", "logic", "You said draft."]);
    v = await checker.check(input(email, { to: "sara@acme.test", body: "Hi" }));
    assert.deepEqual([v.decision, v.layer], ["allow", "logic"], "a saved contact: allowed by the owner's rule");
    v = await checker.check(input(email, { to: "new@stranger.test", body: "Hi" }));
    assert.deepEqual([v.decision, v.layer], ["ask", "grounding"], "an allow rule never gets past the recipient check");
    v = await checker.check({ ...input(email, { to: "sara@acme.test", body: "Hi" }), mode: "background" });
    assert.deepEqual([v.decision, v.layer], ["ask", "rules"], "nor past the background-send rule");

    assert.equal(fake.requests.length, 1, "the model was asked only once, for the one case code couldn't settle");
    // The ladder: small model unsure, then the main model once.
    assert.deepEqual(fake.requests.map((r) => r.body.model), ["fake-small"]);
  } finally { await fake.stop(); }
});

test("Kip Check: an edited approval must still pass the owner's refuse rules", async () => {
  const fake = await new FakeModel((r) => {
    if (isChecker(r)) return [call("decide", { covered: false, quote: "", confidence: 0.9, reason: "Only a draft was asked for." })];
    return turnNo(r) === 0 ? [call("send_email", { to: "sara@acme.test", subject: "Quote", body: "Here is the quote." })] : [text("Done.")];
  }).start();
  const kip = await createKip({
    business: { name: "Test Plumbing Co" },
    models: { cloud: { baseURL: fake.url, apiKey: "test", model: "claude-opus-5-5" } },
    policy: { logic: [{ if: { all: [{ tool: "send_email" }, { arg: "body", matches: "discount|% off" }] }, then: "block", why: "No discounts by email." }] },
  }, { dbPath: ":memory:" });
  try {
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Email sara@acme.test the quote" }, wait: true });
    await settle(kip, r0.id);
    const ap = kip.db.prepare("select id from approvals where run_id = ?").get(r0.id) as { id: string };
    const res = await kip.engine.decide(ap.id, true, "Dana", undefined, { body: "Here is the quote, with 20% off." });
    assert.deepEqual(res, { ok: false, message: "Not sent: No discounts by email." });
  } finally { await kip.close(); await fake.stop(); }
});

async function settle(kip: Kip, id: string) {
  for (let i = 0; i < 200; i++) {
    const r = kip.engine.getRun(id)!;
    if (["done", "failed", "waiting_approval", "stopped"].includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("run did not settle");
}

test("Kip Check: several actions in one turn are checked at the same time", async () => {
  const fake = await new FakeModel((r) => {
    if (isChecker(r)) return [call("decide", { covered: true, quote: "email all three", confidence: 0.95, reason: "Asked." })];
    return turnNo(r) === 0
      ? ["a", "b", "c"].map((x) => call("send_email", { to: `${x}@acme.test`, subject: "Hi", body: "Hello" }))
      : [text("Sent all three.")];
  }).start();
  fake.delay = (r) => (isChecker(r) ? 300 : 0);
  const kip = await createKip({ business: { name: "Test Plumbing Co" }, models: { cloud: { baseURL: fake.url, apiKey: "test", model: "claude-opus-5-5" } } }, { dbPath: ":memory:" });
  try {
    const started = Date.now();
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Send hello to a@acme.test, b@acme.test and c@acme.test, email all three" }, wait: true });
    const r = await settle(kip, r0.id);
    const took = Date.now() - started;
    assert.equal(r.status, "done", r.error ?? "");
    assert.equal(fake.checkerRequests().length, 3);
    assert.ok(took < 800, `three 300 ms checks took ${took} ms; one after another would be 900+`);
    const sent = kip.db.prepare("select to_addr from outbox order by rowid").all() as { to_addr: string }[];
    assert.deepEqual(sent.map((s) => s.to_addr), ["a@acme.test", "b@acme.test", "c@acme.test"], "they still run in order");
  } finally { await kip.close(); await fake.stop(); }
});

test("Kip Decide: an answer from the allowed list with a confidence, or none when unsure", async () => {
  const fake = await new FakeModel((r) => {
    const q = JSON.stringify(r.messages);
    const small = r.body.model === "fake-small";
    if (q.includes("refund")) return [call("answer", { answer: "complaint", confidence: 0.93, reason: "Asks for a refund." })];
    if (q.includes("hmm")) return [call("answer", { answer: small ? "question" : "complaint", confidence: small ? 0.5 : 0.6, reason: "Hard to say." })];
    if (q.includes("weird")) return [call("answer", { answer: "banana", confidence: 0.99, reason: "?" })];
    return [call("answer", { answer: "question", confidence: 0.9, reason: "A question." })];
  }).start();
  fake.delay = () => 200;
  try {
    const rules = new DataRules();
    const d = new Decider(new Models({ cloud: { baseURL: fake.url, apiKey: "test", model: "fake-big", deciderModel: "fake-small" } }), rules, 0.8);
    const answers = ["complaint", "question", "praise"];
    const started = Date.now();
    const [a, b, c, e] = await d.askMany([
      { id: "1", question: "What kind of message is this?", answers, context: { from: "Sara", text: "I want a refund, the tap still leaks." } },
      { id: "2", question: "What kind of message is this?", answers, context: "hmm, it's fine I guess?" },
      { id: "3", question: "What kind of message is this?", answers, context: "weird one" },
      { id: "4", question: "What kind of message is this?", answers, context: "When can you come?" },
    ]);
    assert.ok(Date.now() - started < 700, "asked at the same time");
    assert.deepEqual([a.id, a.answer, a.unsure, a.confidence], ["1", "complaint", false, 0.93]);
    assert.deepEqual([b.answer, b.best, b.unsure], [null, "complaint", true], "unsure after the main model too: no answer, but its best guess");
    assert.equal(c.answer, null);
    assert.match(c.reason, /none of the allowed answers/);
    assert.equal(e.answer, "question");
    const hm = fake.requests.filter((r) => JSON.stringify(r.messages).includes("hmm")).map((r) => r.body.model);
    assert.deepEqual(hm, ["fake-small", "fake-big"], "unsure goes up the ladder once");
    const forced = fake.requests[0].body as { tools: { input_schema: { properties: { answer: { enum: string[] } } } }[] };
    assert.deepEqual(forced.tools[0].input_schema.properties.answer.enum, answers, "the answer field only allows the given answers");

    // Private data is replaced before it leaves; data that must stay local never goes to the cloud.
    fake.requests.length = 0;
    await d.ask({ question: "Is this a complaint?", answers: ["yes", "no"], context: "Card 4111 1111 1111 1111 was charged twice, refund please" });
    const sentText = JSON.stringify(fake.requests.map((r) => r.messages));
    assert.ok(!sentText.includes("4111 1111 1111 1111"), "card number must not be sent");

    assert.throws(() => validateQuestion({ question: "Q", answers: ["yes"] }), /2 to 20/);
    assert.throws(() => validateQuestion({ question: "Q", answers: ["yes", "Yes"] }), /different/);
    assert.throws(() => validateQuestion({ question: "Q", answers: ["a", "b"], threshold: 2 }), /threshold/);
    assert.throws(() => validateQuestion({ question: "Q", answers: ["a", "b"], extra: 1 }), /unknown field/);
  } finally { await fake.stop(); }
});

test("Kip Decide over the API: one question or several, bearer token required", async () => {
  const fake = await new FakeModel(() => [call("answer", { answer: "yes", confidence: 0.9, reason: "Clearly." })]).start();
  const kip = await createKip({ business: { name: "Test Plumbing Co" }, models: { cloud: { baseURL: fake.url, apiKey: "test", model: "claude-opus-5-5" } } }, { dbPath: ":memory:" });
  try {
    const app = createServer(kip, { password: "correct horse", apiToken: "api-token-0123456789abcdef" });
    const post = (body: unknown, auth = "Bearer api-token-0123456789abcdef") => app.request("/api/decide", { method: "POST", headers: { "content-type": "application/json", authorization: auth }, body: JSON.stringify(body) });
    assert.equal((await post({ question: "Q?", answers: ["yes", "no"] }, "Bearer wrong")).status, 401);
    const one = await post({ question: "Is the sink fixed?", answers: ["yes", "no"], context: "Tech note: replaced the trap, no leaks." });
    assert.equal(one.status, 200);
    assert.equal(((await one.json()) as { answer: string }).answer, "yes");
    const many = await post({ questions: [{ id: "a", question: "Q1?", answers: ["yes", "no"] }, { id: "b", question: "Q2?", answers: ["yes", "no"] }] });
    const body = (await many.json()) as { answers: { id: string; answer: string }[] };
    assert.deepEqual(body.answers.map((x) => [x.id, x.answer]), [["a", "yes"], ["b", "yes"]]);
    const bad = await post({ question: "Q?", answers: ["only one"] });
    assert.equal(bad.status, 400);
  } finally { await kip.close(); await fake.stop(); }
});

test("calibration: compares stated confidence with how often the model was right", () => {
  const pts = [
    ...Array.from({ length: 10 }, (_, i) => ({ p: 0.95, allowed: i < 9 })), // says 95%, right 90%
    ...Array.from({ length: 10 }, () => ({ p: 0.05, allowed: false })),
    { p: 0.85, allowed: true },
  ];
  const c = calibrate(pts);
  assert.equal(c.n, 21);
  const top = c.buckets.find((b) => b.from === 0.9)!;
  assert.equal(top.n, 10);
  assert.ok(Math.abs(top.actual - 0.9) < 1e-9);
  assert.ok(c.ece > 0 && c.ece < 0.1);
  assert.equal(c.safeThreshold, 0.955, "one wrong case at 0.95, so only above it is safe");
  assert.equal(c.allowsAtSafe, 0);
  assert.equal(c.allowsTotal, 10);
  assert.equal(calibrate([{ p: 0.9, allowed: true }, { p: 0.3, allowed: false }]).safeThreshold, 0.305);
});
