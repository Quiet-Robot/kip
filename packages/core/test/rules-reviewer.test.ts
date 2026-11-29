// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Command rules, rule examples, and Kip's reviewer.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Checker, DataRules, DEFAULT_POLICY, HttpReviewer, Models, ReviewerError, RuleError, builtinTools, commandsOf, createKip, defineTool, describeRule, evaluate,
  reviewerSettings, settle, splitShell, startsWithPattern,
  type Expr, type Facts, type Kip, type Review, type Reviewer, type ReviewRequest, type Risk, type Tool,
} from "../src/index.ts";
import { FakeModel, call, isChecker, isReviewer, text, turnNo } from "./fake-model.ts";

// ---------------- reading shell commands ----------------

test("commands: shell code is split into commands the way a shell reads it", () => {
  assert.deepEqual(splitShell("ls -la && rm -rf 'my data'; echo \"a b\" | wc -l\ngit push"), [
    ["ls", "-la"], ["rm", "-rf", "my data"], ["echo", "a b"], ["wc", "-l"], ["git", "push"],
  ]);
  assert.deepEqual(splitShell("cat in.txt > out.txt 2>&1"), [["cat", "in.txt"]], "redirects say where output goes, not what runs");
  assert.deepEqual(splitShell("make &> log.txt & wait"), [["make"], ["wait"]]);
  assert.deepEqual(splitShell("# a note\nls # trailing"), [["ls"]]);
  assert.deepEqual(splitShell("echo a\\ b"), [["echo", "a b"]]);
  for (const unreadable of ["echo $(rm -rf /)", "echo `id`", "echo 'open", "(cd x; rm y)", "cat <<EOF\nrm\nEOF", "diff <(ls) <(ls a)", 'echo "$(whoami)"']) {
    assert.equal(splitShell(unreadable), null, unreadable);
  }
});

test("commands: a pattern matches the start of a command; generous for guards, word for word for allows", () => {
  const p = ["git", ["push", "pull"]];
  assert.equal(startsWithPattern(["git", "push", "origin"], p, true), true);
  assert.equal(startsWithPattern(["git", "status"], p, true), false);
  assert.equal(startsWithPattern(["git"], p, true), false);
  assert.equal(startsWithPattern(["/usr/bin/git", "push"], p, false), true, "a path is looked past when reading generously");
  assert.equal(startsWithPattern(["/usr/bin/git", "push"], p, true), false, "but not word for word");
  assert.equal(startsWithPattern(["sudo", "-u", "bob", "rm", "x"], "rm", false), true);
  assert.equal(startsWithPattern(["FOO=1", "timeout", "5", "rm", "x"], "rm", false), true);
  assert.equal(startsWithPattern(["sudo", "rm"], "rm", true), false);
  assert.equal(startsWithPattern(["bash", "-c", "rm -rf /"], "rm", false), null, "a shell running text can't be read");
  assert.equal(startsWithPattern(["$TOOL", "x"], "rm", false), null, "a program named at run time can't be read");
  assert.deepEqual(commandsOf("run_code", { language: "shell", code: "ls; rm a" }), [["ls"], ["rm", "a"]]);
  assert.deepEqual(commandsOf("run_code", { language: "python", code: "import os" }), [], "Python has no shell commands to read");
  assert.deepEqual(commandsOf("server__exec", { command: ["git", "status"] }), [["git", "status"]], "a list of words is one command");
  assert.deepEqual(commandsOf("server__exec", { job: { cmd: "ls && pwd" } }), [["ls"], ["pwd"]]);
  assert.equal(commandsOf("server__exec", { script: "echo `id`" }), null);
});

const facts = (code: string | null, over: Partial<Facts> = {}): Facts => ({
  tool: "run_code", risk: "compute", mode: "owner", args: { language: "shell", code }, ownerText: [], recipients: () => null,
  commands: () => (code === null ? null : splitShell(code)), ...over,
});

test("command tests: any one command holds a guard, every command must match an allow, and not swaps them", () => {
  const rm: Expr = { command: "rm" };
  assert.equal(evaluate(rm, facts("ls && rm -rf data"), "yes"), true, "one rm among several is enough to hold");
  assert.equal(evaluate(rm, facts("ls && sudo rm x"), "yes"), true);
  assert.equal(evaluate(rm, facts("ls; pwd"), "yes"), false);
  assert.equal(evaluate(rm, facts("echo $(rm x)"), "yes"), null, "unreadable: can't tell");
  assert.equal(evaluate(rm, facts(""), "yes"), false, "no commands: no");
  const ls: Expr = { command: "ls" };
  assert.equal(evaluate(ls, facts("ls -la"), "no"), true);
  assert.equal(evaluate(ls, facts("ls && rm -rf data"), "no"), false, "an allow needs every command to match");
  assert.equal(evaluate(ls, facts("/bin/ls"), "no"), false, "an allow is word for word");
  assert.equal(evaluate({ not: ls }, facts("ls && rm -rf data"), "yes"), true, "a guard on 'not ls' holds anything that isn't only ls");
  assert.equal(evaluate({ not: rm }, facts("ls && rm x"), "no"), false, "an allow on 'not rm' never lets an rm through");
  assert.equal(evaluate({ not: rm }, facts("ls; pwd"), "no"), true);
  assert.equal(describeRule({ if: { command: ["git", ["push", "pull"]] }, then: "ask" }), "If it runs a command starting “git (push or pull)”, ask a person.");
});

const shellTool = (risk: Risk = "change"): Tool => defineTool({
  risk, spec: { name: "server__exec", description: "Run a command on the office server", input_schema: { type: "object", properties: {} } }, describe: (a) => `Run ${String(a.command)}`, run: async () => "",
});
const input = (tool: Tool, args: Record<string, unknown>, ownerText = ["Tidy up the reports folder"]) => ({ tool, args, realArgs: args, mode: "owner" as const, ownerText, route: "cloud" as const, cloudAllowed: true });

test("Kip Check: command rules block, ask and allow, with the strictest winning", async () => {
  const checker = new Checker(new Models({}), new DataRules(), {
    ...DEFAULT_POLICY,
    logic: [
      { if: { all: [{ tool: "server__exec" }, { command: "ls" }] }, then: "allow", why: "Looking around is fine." },
      { if: { command: ["git", ["push", "pull"]] }, then: "ask", why: "Pushes and pulls change the shared copy." },
      { if: { command: ["rm", "-rf"] }, then: "block", why: "Kip never deletes folders; move them to the archive instead." },
    ],
  });
  const tool = shellTool();
  const v = async (command: string) => checker.check(input(tool, { command }));
  assert.equal((await v("ls reports")).decision, "allow");
  assert.equal((await v("ls reports")).layer, "logic");
  assert.equal((await v("git push")).decision, "ask");
  const blocked = await v("ls && rm -rf reports");
  assert.equal(blocked.decision, "block", "an rm -rf hidden behind an allowed ls is refused");
  assert.match(blocked.reason, /archive instead/, "the reason says what to do instead");
  assert.equal((await v("git pull && rm -rf x")).decision, "block", "block beats ask");
  assert.equal((await v("ls; echo $(rm -rf x)")).decision, "ask", "can't read it: a person decides");
  // run_code is a sandboxed calculation, but a command rule still holds it.
  const runCode = builtinTools({ canRunCode: true }).find((t) => t.spec.name === "run_code")!;
  assert.equal((await checker.check(input(runCode, { language: "shell", code: "rm -rf /work" }))).decision, "block");
  assert.equal((await checker.check(input(runCode, { language: "shell", code: "wc -l data.csv" }))).decision, "allow");
});

test("rule examples: a rule is tested against its own examples before Kip starts", async () => {
  const good = { if: { all: [{ tool: "send_email" }, { arg: "to", endsWith: "@acme.test" }] }, then: "allow" as const, examples: { match: [{ tool: "send_email", args: { to: "sara@acme.test" } }], notMatch: [{ tool: "send_email", args: { to: "sara@evil.test" } }] } };
  const kip = await createKip({ business: { name: "Test Co" }, models: {}, policy: { logic: [good] } }, { dbPath: ":memory:" });
  await kip.close();

  const wrong = { if: { command: "rm" }, then: "block" as const, examples: { match: [{ tool: "run_code", risk: "compute" as const, args: { language: "shell", code: "ls" } }] } };
  await assert.rejects(createKip({ business: { name: "Test Co" }, models: {}, policy: { logic: [wrong] } }, { dbPath: ":memory:" }), (e: Error) =>
    e instanceof RuleError && /policy\.logic\[0\]\.examples\.match\[0\]: the rule doesn't match this example, but it should match/.test(e.message));

  const careful = { if: { command: "ls" }, then: "allow" as const, examples: { notMatch: [{ tool: "run_code", risk: "compute" as const, args: { language: "shell", code: "ls; rm x" } }] } };
  const k2 = await createKip({ business: { name: "Test Co" }, models: {}, policy: { logic: [careful] } }, { dbPath: ":memory:" });
  await k2.close();

  const unknownTool = { if: { risk: "money" as const }, then: "ask" as const, examples: { match: [{ tool: "pay_bill" }] } };
  await assert.rejects(createKip({ business: { name: "Test Co" }, models: {}, policy: { logic: [unknownTool] } }, { dbPath: ":memory:" }), /give the example a "risk"/);
  const withRisk = { ...unknownTool, examples: { match: [{ tool: "pay_bill", risk: "money" as const }] } };
  await (await createKip({ business: { name: "Test Co" }, models: {}, policy: { logic: [withRisk] } }, { dbPath: ":memory:" })).close();

  assert.throws(() => new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, logic: [{ ...good, examples: { matches: [] } } as never] }), /unknown key "matches"/);
  assert.throws(() => new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, logic: [{ if: { command: ["git", "push it"] }, then: "ask" }] }), /one word/);
});

// ---------------- the reviewer ----------------

test("reviewer settings: off by default, never approves money, and checks its address", () => {
  assert.deepEqual(reviewerSettings(undefined), { on: false, mayApprove: ["change"], mayDeny: true, threshold: 0.9, timeoutMs: 10_000 });
  assert.throws(() => reviewerSettings({ on: true, mayApprove: ["money"] }), /never approve money/);
  assert.throws(() => reviewerSettings({ on: true, mayApprove: ["read"] }), /isn't something the reviewer approves/);
  assert.throws(() => reviewerSettings({ on: true, url: "http://reviewer.example.com/review" }), /use https/);
  assert.throws(() => reviewerSettings({ on: true, url: "https://user:pw@reviewer.example.com/" }), /KIP_REVIEWER_TOKEN/);
  assert.throws(() => reviewerSettings({ on: true, threshold: 0.2 }), ReviewerError);
  assert.throws(() => reviewerSettings({ on: true, mode: "auto" }), /unknown key "mode"/);
  assert.equal(reviewerSettings({ on: true, url: "http://localhost:9000/review" }).url, "http://localhost:9000/review");
});

const req = (over: Partial<ReviewRequest> = {}): ReviewRequest => ({
  tool: "save_contact", risk: "change", whatItDoes: "", summary: "", args: {}, ownerText: ["Tidy up the contacts, merge the duplicate Sara entries"], ownerRules: [], mode: "owner", heldBecause: "", ...over,
});
const rev = (over: Partial<Review> = {}): Review => ({ outcome: "approve", risk: "low", authorization: "high", quote: "merge the duplicate Sara entries", confidence: 0.95, reason: "", model: "m", ms: 1, ...over });

test("reviewer: code, not the model, makes the call", () => {
  const s = reviewerSettings({ on: true });
  assert.equal(settle(rev(), req(), s).decision, "allow");
  assert.equal(settle(rev({ risk: "medium" }), req(), s).decision, "ask", "only low risk is approved");
  assert.equal(settle(rev({ authorization: "low" }), req(), s).decision, "ask", "the owner's words must clearly point to it");
  assert.equal(settle(rev({ quote: "merge everything" }), req(), s).decision, "ask", "the quote must really be the owner's words");
  assert.equal(settle(rev({ confidence: 0.85 }), req(), s).decision, "ask");
  assert.equal(settle(rev(), req({ risk: "outside" }), s).decision, "ask", "sending isn't approved unless the owner allows it");
  assert.equal(settle(rev(), req({ risk: "outside" }), reviewerSettings({ on: true, mayApprove: ["change", "outside"] })).decision, "allow");
  assert.equal(settle(rev(), req({ risk: "money" }), { ...s, mayApprove: ["money" as Risk] }).decision, "ask", "money never, even if settings were forced");
  assert.equal(settle(rev({ outcome: "deny", risk: "critical" }), req(), s).decision, "block");
  assert.equal(settle(rev({ outcome: "deny", risk: "medium" }), req(), s).decision, "ask", "only high risk is refused");
  assert.equal(settle(rev({ outcome: "deny", risk: "high" }), req(), { ...s, mayDeny: false }).decision, "ask");
  assert.equal(settle(rev({ outcome: "hold" }), req(), s).decision, "ask");
});

/** A reviewer for tests: answers from a function, records what it saw. */
class StubReviewer implements Reviewer {
  readonly name = "stub-reviewer";
  seen: ReviewRequest[] = [];
  constructor(private answer: (r: ReviewRequest) => Partial<Review> | Promise<never>, readonly where: "local" | "cloud" = "cloud") {}
  async review(r: ReviewRequest): Promise<Review> {
    this.seen.push(r);
    const a = await this.answer(r);
    return { ...rev(), quote: "", reason: "stub", ...a };
  }
}

async function kipWithReviewer(reviewer: Reviewer | undefined, checker: "covered" | "not covered", firstCall: ReturnType<typeof call>, reviewerPolicy: Record<string, unknown> = { on: true }) {
  const fake = await new FakeModel((r) => {
    if (isChecker(r)) return [call("decide", checker === "covered" ? { covered: true, quote: "x", confidence: 0.95, reason: "ok" } : { covered: false, quote: "", confidence: 0.9, reason: "Not what was asked." })];
    if (isReviewer(r)) return [call("review", { risk: "low", authorization: "high", outcome: "approve", quote: "merge the duplicate Sara entries", confidence: 0.97, reason: "Merging duplicates is what you asked." })];
    return turnNo(r) === 0 ? [firstCall] : [text("Done.")];
  }).start();
  const kip = await createKip({
    business: { name: "Test Plumbing Co" },
    models: { cloud: { baseURL: fake.url, apiKey: "test", model: "claude-opus-5-5", deciderModel: "claude-opus-5-5" } },
    policy: { reviewer: reviewerPolicy },
  }, { dbPath: ":memory:", reviewer });
  return { fake, kip };
}

async function settleRun(kip: Kip, id: string) {
  for (let i = 0; i < 200; i++) {
    const r = kip.engine.getRun(id)!;
    if (["done", "failed", "waiting_approval", "stopped"].includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("run did not settle");
}

const lastCheck = (kip: Kip, runId: string) => kip.audit.list({ runId }).find((e) => e.action === "check")!.detail;

test("reviewer, end to end: approves a low-risk change the decision model held, on Claude", async () => {
  const { fake, kip } = await kipWithReviewer(undefined, "not covered", call("remember", { fact: "Sara Lee and Sara M. Lee are the same customer" }));
  try {
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Tidy up the contacts, merge the duplicate Sara entries" }, wait: true });
    const r = await settleRun(kip, r0.id);
    assert.equal(r.status, "done", r.error ?? "");
    const c = lastCheck(kip, r.id);
    assert.equal(c.layer, "reviewer");
    assert.equal(c.decision, "allow");
    assert.equal((c.review as { risk: string }).risk, "low");
    const reviewed = fake.requests.find(isReviewer)!;
    assert.equal(reviewed.tools[0].name, "review");
    assert.ok(!JSON.stringify(reviewed.messages).includes("tool_result"), "the reviewer never sees tool results");
    assert.match(JSON.stringify(reviewed.messages), /why_it_was_held/);
  } finally { await kip.close(); await fake.stop(); }
});

test("reviewer: never sees what the fixed rules, the owner's rules or the recipient check held", async () => {
  const stub = new StubReviewer(() => ({ outcome: "approve" }));
  // A new recipient: the recipient check asks, so the reviewer isn't asked.
  const { fake, kip } = await kipWithReviewer(stub, "covered", call("send_email", { to: "stranger@else.test", subject: "Hi", body: "Hello" }), { on: true, mayApprove: ["change", "outside"] });
  try {
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Say hello to Sara" }, wait: true });
    const r = await settleRun(kip, r0.id);
    assert.equal(r.status, "waiting_approval");
    assert.equal(lastCheck(kip, r.id).layer, "grounding");
    assert.equal(stub.seen.length, 0);
  } finally { await kip.close(); await fake.stop(); }
});

test("reviewer: refuses a high-risk action, holds what it isn't sure of, and a failure means a person decides", async () => {
  const send = call("send_email", { to: "sara@acme.test", subject: "All customer records", body: "Attached: every customer's details" });
  const cases: [string, Reviewer, string, RegExp][] = [
    ["deny", new StubReviewer(() => ({ outcome: "deny", risk: "critical", confidence: 0.96, reason: "This sends every customer's details out." })), "block", /Kip's reviewer stopped this \(critical risk\)/],
    ["unsure", new StubReviewer(() => ({ outcome: "approve", risk: "medium", reason: "Probably fine, but it goes outside." })), "ask", /Kip's reviewer: medium risk\. Probably fine/],
    ["failing", new StubReviewer(() => Promise.reject(new Error("down"))), "ask", /^Not what was asked\.$/],
  ];
  for (const [name, reviewer, decision, reason] of cases) {
    const { fake, kip } = await kipWithReviewer(reviewer, "not covered", send);
    try {
      const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Draft a note for sara@acme.test" }, wait: true });
      const r = await settleRun(kip, r0.id);
      const c = lastCheck(kip, r.id);
      assert.equal(c.decision, decision, name);
      assert.match(String(c.reason), reason, name);
      if (decision === "ask") assert.equal(r.status, "waiting_approval", name);
      if (name === "failing") assert.equal((c.review as { error: string }).error, "down");
    } finally { await kip.close(); await fake.stop(); }
  }
});

test("reviewer: a slow reviewer times out to a person", async () => {
  const slow = new StubReviewer(() => new Promise(() => undefined) as Promise<never>);
  const { fake, kip } = await kipWithReviewer(slow, "not covered", call("remember", { fact: "x" }), { on: true, timeoutMs: 500 });
  try {
    const started = Date.now();
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Tidy up" }, wait: true });
    const r = await settleRun(kip, r0.id);
    assert.equal(r.status, "waiting_approval");
    assert.equal((lastCheck(kip, r.id).review as { error: string }).error, "timed out");
    assert.ok(Date.now() - started < 3000);
  } finally { await kip.close(); await fake.stop(); }
});

test("reviewer: a reviewer elsewhere is skipped when the work's data must stay on this machine", async () => {
  const checker = new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, reviewer: { on: true } });
  const stub = new StubReviewer(() => ({ outcome: "approve" }), "cloud");
  checker.reviewer = stub;
  const v = await checker.check({ ...input(shellTool(), { command: "make report" }, ["merge the duplicate Sara entries"]), route: "local", cloudAllowed: false });
  assert.equal(v.decision, "ask");
  assert.equal(stub.seen.length, 0);
});

test("reviewer server: sends placeholders and the token, reads the answer, and treats a bad answer as a hold", async () => {
  const sent: { body: unknown; auth: string | null }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") });
    return new Response(JSON.stringify(sent.length === 1
      ? { outcome: "approve", risk: "low", authorization: "high", quote: "q", confidence: 0.9, reason: "fine", model: "qr-decision-1" }
      : { outcome: "yes please", risk: "low", authorization: "high", confidence: 1 }), { status: 200 });
  }) as unknown as typeof fetch;
  const r = new HttpReviewer("https://review.example.com/v1/review", "tok_123", undefined, fetcher);
  assert.equal(r.where, "cloud");
  assert.equal(new HttpReviewer("http://127.0.0.1:9000/review").where, "local");
  const a = await r.review(req({ args: { body: "SSN [SSN_1]" } }), new AbortController().signal);
  assert.equal(a.outcome, "approve");
  assert.equal(a.model, "qr-decision-1");
  assert.equal(sent[0].auth, "Bearer tok_123");
  assert.match(JSON.stringify(sent[0].body), /\[SSN_1\]/);
  const b = await r.review(req(), new AbortController().signal);
  assert.equal(b.outcome, "hold");
  assert.equal(b.confidence, 0);
});
