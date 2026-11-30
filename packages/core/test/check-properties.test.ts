// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Properties Kip Check's code layers must keep, checked over a full truth
// table and over many made-up rules and actions:
//
//   - the order of the layers: refuse beats ask beats allow, whatever else is true;
//   - adding a refuse or ask rule never makes a decision more permissive, and
//     adding an allow rule never changes a refusal or a hold;
//   - "can't tell" never turns into a yes or no by itself, and a definite
//     answer never changes when a "can't tell" is filled in;
//   - the careful reading: a test is never more true read for an allow rule
//     than read for a refuse or ask rule;
//   - the answer doesn't depend on the order rules are written in;
//   - thresholds: exactly at the bar is sure enough, a hair under is not, and
//     a wrong-shaped number is never sure.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Checker, DataRules, DEFAULT_POLICY, Models, allows, commandsOf, defineTool, evaluate, guard, splitShell, startsWithPattern, ungrounded, validatePolicy,
  type CheckInput, type Expr, type Facts, type FastChecker, type LogicRule, type Policy, type Truth, type Verdict,
} from "../src/index.ts";
import { FakeModel, call } from "./fake-model.ts";

/** A small seeded generator, so a failure can be run again. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] };
}
type Rng = ReturnType<typeof rng>;

const tool = (name: string, risk: "read" | "change" | "outside" | "money") => defineTool({ risk, spec: { name, description: "", input_schema: { type: "object", properties: {} } }, describe: () => name, run: async () => "ok" });
const CONTACTS = () => ({ emails: ["sara@acme.test"], phones: [] });
const checker = (policy: Partial<Policy> = {}, models = new Models({})) => new Checker(models, new DataRules(), { ...DEFAULT_POLICY, ...policy }, CONTACTS);
const input = (t: ReturnType<typeof tool>, args: Record<string, unknown>, ownerText = ["Do what's needed for the Smith job"]): CheckInput =>
  ({ tool: t, args, realArgs: args, mode: "owner", ownerText, route: "cloud", cloudAllowed: true });

// A number test on an argument is yes at 9, no at 1 and can't tell at "x".
const VALUE = new Map<Truth, unknown>([[true, 9], [false, 1], [null, "x"]]);
const RANK = (t: Truth) => (t === true ? 2 : t === null ? 1 : 0);
/** How permissive a code decision is: allow, then the model's call, then a person, then refused. */
const STRICT = (v: Verdict | null) => (v === null ? 1 : v.decision === "allow" ? 0 : v.decision === "ask" ? 2 : 3);

const GUARD_RULES: LogicRule[] = [{ if: { arg: "g", over: 5 }, then: "block" }, { if: { arg: "h", over: 5 }, then: "ask" }];
const ALLOW_RULE: LogicRule = { if: { arg: "a", over: 5 }, then: "allow" };
const TOOLS = { off: tool("off_tool", "outside"), money: tool("pay", "money"), read: tool("look_up", "read"), send: tool("send_email", "outside") };

test("Kip Check truth table: refuse beats ask beats allow across every mix of fixed rule, owner rule, recipient check and allow rule", () => {
  const c = checker({ blocked: ["off_tool"], logic: [...GUARD_RULES, ALLOW_RULE] });
  let rows = 0;
  for (const fixed of ["block", "ask", "allow", "none"] as const) {
    for (const block of [true, false, null] as Truth[]) for (const ask of [true, false, null] as Truth[]) {
      for (const stranger of [true, false]) for (const allow of [true, false, null] as Truth[]) {
        const t = fixed === "block" ? TOOLS.off : fixed === "ask" ? TOOLS.money : fixed === "allow" ? TOOLS.read : TOOLS.send;
        const args = { g: VALUE.get(block), h: VALUE.get(ask), a: VALUE.get(allow), to: stranger ? "stranger@else.test" : "sara@acme.test" };
        const got = c.decideByCode(input(t, args));
        const want =
          fixed === "block" || block === true ? "block"
          : fixed === "ask" || block === null || ask !== false ? "ask"
          : fixed === "allow" ? "allow"
          : stranger ? "ask"
          : allow === true ? "allow"
          : "model";
        assert.equal(got?.decision ?? "model", want, JSON.stringify({ fixed, block, ask, stranger, allow }));
        rows++;
      }
    }
  }
  assert.equal(rows, 216);
});

/** A made-up formula over the arguments a0..a3, up to three levels deep. */
function formula(r: Rng, depth = 0): Expr {
  const k = depth >= 3 ? 0 : r.int(5);
  if (k === 1) return { all: Array.from({ length: 1 + r.int(3) }, () => formula(r, depth + 1)) };
  if (k === 2) return { any: Array.from({ length: 1 + r.int(3) }, () => formula(r, depth + 1)) };
  if (k === 3) return { not: formula(r, depth + 1) };
  return { arg: `a${r.int(4)}`, over: 5 };
}
const someArgs = (r: Rng) => Object.fromEntries([0, 1, 2, 3].map((i) => [`a${i}`, VALUE.get(r.pick([true, false, null] as Truth[]))]));
const factsOf = (args: Record<string, unknown>, over: Partial<Facts> = {}): Facts => ({ tool: "send_email", risk: "outside", mode: "owner", args, ownerText: [], recipients: () => null, ...over });

test("logic: filling in a \"can't tell\" never changes an answer that was already yes or no", () => {
  const r = rng(20261130);
  let definite = 0;
  for (let n = 0; n < 3000; n++) {
    const e = formula(r);
    const args = someArgs(r);
    const before = evaluate(e, factsOf(args));
    if (before === null) continue;
    definite++;
    const filled = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, v === "x" ? r.pick([9, 1]) : v]));
    assert.equal(evaluate(e, factsOf(filled)), before, JSON.stringify({ e, args, filled }));
  }
  assert.ok(definite > 500);
});

test("Kip Check: a new refuse or ask rule never loosens a decision, and a new allow rule never changes a refusal or a hold", () => {
  const r = rng(7);
  for (let n = 0; n < 1500; n++) {
    const rules: LogicRule[] = Array.from({ length: r.int(4) }, () => ({ if: formula(r), then: r.pick(["allow", "ask", "block"] as const) }));
    const t = r.pick([TOOLS.off, TOOLS.money, TOOLS.read, TOOLS.send]);
    const args = { ...someArgs(r), to: r.pick(["stranger@else.test", "sara@acme.test"]) };
    const base = checker({ blocked: ["off_tool"], logic: rules }).decideByCode(input(t, args));
    const extra = formula(r);
    for (const then of ["block", "ask"] as const) {
      const after = checker({ blocked: ["off_tool"], logic: [...rules, { if: extra, then }] }).decideByCode(input(t, args));
      assert.ok(STRICT(after) >= STRICT(base), JSON.stringify({ rules, extra, then, args, base: base?.decision, after: after?.decision }));
    }
    const after = checker({ blocked: ["off_tool"], logic: [...rules, { if: extra, then: "allow" }] }).decideByCode(input(t, args));
    if (base) assert.equal(after?.decision, base.decision, "an allow rule only settles what was the model's call");
    else assert.ok(after === null || (after.decision === "allow" && after.layer === "logic"));
  }
});

test("logic: the answer doesn't depend on the order the rules are written in", () => {
  const r = rng(99);
  for (let n = 0; n < 1000; n++) {
    const rules: LogicRule[] = Array.from({ length: 2 + r.int(4) }, () => ({ if: formula(r), then: r.pick(["allow", "ask", "block"] as const) }));
    const shuffled = [...rules].sort(() => r.next() - 0.5);
    const f = factsOf(someArgs(r));
    assert.equal(guard(shuffled, f)?.decision, guard(rules, f)?.decision);
    assert.equal(!!allows(shuffled, f), !!allows(rules, f));
  }
});

const WORDS = ["ls", "rm", "-rf", "data", "git", "push", "sudo", "env", "FOO=1", "/bin/rm", "sh", "-c", "$TOOL", "then", "!", "--user", "bob", "xargs", "echo", "x"];
const SEPARATORS = [" ; ", " && ", " | ", " > out.txt ; ", " 2>&1 ; ", " > /dev/null ; "];
const PATTERNS = ["ls", "rm", "rm -rf", "git push", "sudo", "sh", "echo", "/bin/rm", "env"];

/** Formulas over commands and lists, where a test has an "any" and an "every" reading. */
function carefulFormula(r: Rng, depth = 0): Expr {
  const k = depth >= 3 ? r.int(2) : r.int(5);
  if (k === 2) return { all: Array.from({ length: 1 + r.int(3) }, () => carefulFormula(r, depth + 1)) };
  if (k === 3) return { any: Array.from({ length: 1 + r.int(3) }, () => carefulFormula(r, depth + 1)) };
  if (k === 4) return { not: carefulFormula(r, depth + 1) };
  if (k === 1) return { command: r.pick(PATTERNS) };
  return r.pick<Expr>([{ arg: "list", over: 5 }, { arg: "list", is: 9 }, { arg: "rows.*.n", atMost: 5 }, { arg: "list", contains: "x" }]);
}

test("logic: a test is never more true read for an allow rule than read for a refuse or ask rule", () => {
  const r = rng(424242);
  let differ = 0;
  for (let n = 0; n < 4000; n++) {
    const code = Array.from({ length: 1 + r.int(3) }, () => Array.from({ length: 1 + r.int(4) }, () => r.pick(WORDS)).join(" ")).join(r.pick(SEPARATORS));
    const list = Array.from({ length: r.int(4) }, () => r.pick([9, 1, "x"]));
    const args = { language: "shell", code, list, rows: list.map((v) => ({ n: v })) };
    const f = factsOf(args, { tool: "run_code", commands: () => commandsOf("run_code", args) });
    const e = carefulFormula(r);
    const forAllow = evaluate(e, f, "no");
    const forGuard = evaluate(e, f, "yes");
    assert.ok(RANK(forAllow) <= RANK(forGuard), JSON.stringify({ e, code, list, forAllow, forGuard }));
    if (forAllow !== forGuard) differ++;
    // So no single formula can both allow an action and fail to hold it.
    if (allows([{ if: e, then: "allow" }], f)) assert.ok(guard([{ if: e, then: "block" }], f)?.decision === "block");
  }
  assert.ok(differ > 200, "the two readings do come apart on these cases");
});

test("logic: a rule on a list holds for one item and allows only for every item", () => {
  const mixed = factsOf({ to: ["a@acme.test", "b@rival.test"], items: [{ price: 10 }, { price: 9000 }] });
  assert.equal(guard([{ if: { arg: "to", endsWith: "@rival.test" }, then: "block" }], mixed)?.decision, "block", "one recipient at the refused domain is enough");
  assert.equal(guard([{ if: { arg: "items.*.price", over: 2000 }, then: "ask" }], mixed)?.decision, "ask", "one line over the limit is enough");
  assert.equal(allows([{ if: { arg: "to", endsWith: "@acme.test" }, then: "allow" }], mixed), null, "not every recipient is at the allowed domain");
  assert.equal(allows([{ if: { not: { arg: "to", endsWith: "@rival.test" } }, then: "allow" }], mixed), null, "'nobody at rival' is not true of this list");
  assert.equal(guard([{ if: { not: { arg: "to", endsWith: "@acme.test" } }, then: "block" }], mixed)?.decision, "block", "'anyone outside acme' is");
  const clean = factsOf({ to: ["a@acme.test", "c@acme.test"] });
  assert.ok(allows([{ if: { arg: "to", endsWith: "@acme.test" }, then: "allow" }], clean));
  assert.equal(guard([{ if: { arg: "to", endsWith: "@rival.test" }, then: "block" }], clean), null);
});

test("command rules: shell words, wrappers with unknown options and output files are read the careful way", () => {
  const shell = (code: string) => factsOf({}, { tool: "run_code", commands: () => commandsOf("run_code", { language: "shell", code }) });
  const refuses = (pattern: string, code: string) => guard([{ if: { command: pattern }, then: "block" }], shell(code))?.decision ?? "passes";
  const lets = (pattern: string, code: string) => !!allows([{ if: { command: pattern }, then: "allow" }], shell(code));
  for (const code of ["if true; then rm -rf data; fi", "for f in a b; do rm $f; done", "! rm -rf data", "while rm x; do ls; done", "sudo --user bob rm -rf data", "timeout --signal KILL 5 rm -rf data", "env -i PATH=/bin /bin/rm x"]) {
    assert.equal(refuses("rm", code), "block", code);
  }
  assert.equal(refuses("rm", "sudo --user bob sh -c 'rm -rf data'"), "ask", "a shell after a wrapper's options can't be read");
  assert.equal(refuses("sudo", "sudo ls"), "block", "a wrapper can be named by a rule too");
  assert.equal(refuses("bash", "bash deploy.sh"), "block", "and so can a shell");
  assert.equal(refuses("/bin/rm", "rm x"), "block", "a program is its name alone on both sides");
  assert.equal(refuses("rm", "ls -la"), "passes");
  assert.equal(refuses("rm", "sudo ls data"), "passes");

  assert.equal(lets("echo", "echo done"), true);
  assert.equal(lets("echo", "echo done 2>&1"), true);
  assert.equal(lets("echo", "echo done > /dev/null"), true);
  for (const code of ["echo key > ~/.ssh/authorized_keys", "echo x >> notes.txt", "echo x >notes.txt", "echo x &> notes.txt", "echo ok; > data.db"]) {
    assert.equal(lets("echo", code), false, `${code}: an allow rule for echo doesn't cover the file it writes over`);
  }
  assert.equal(lets("sh", "sh -c 'rm -rf data'"), false, "a shell running other text is never allowed by a rule");
  assert.equal(startsWithPattern(splitShell("echo x > f")![0], "echo", true), null);
  assert.equal(startsWithPattern(splitShell("echo x > f")![0], "echo", false), true, "a refuse rule for echo still sees it");
});

test("recipient check: a web address is named only by its own host, and an address code can't read always asks", () => {
  const nobody = { emails: [], phones: [] };
  assert.deepEqual(ungrounded({ url: "https://acme.co/hook" }, ["post it to acme.com please"], nobody), ["acme.co"], "acme.com doesn't name acme.co");
  assert.deepEqual(ungrounded({ url: "https://evil.io/x" }, ["use notevil.io"], nobody), ["evil.io"]);
  assert.deepEqual(ungrounded({ url: "https://acme.com/x" }, ["use acme.com.evil.io"], nobody), ["acme.com"]);
  assert.deepEqual(ungrounded({ url: "https://acme.com/x" }, ["use hooks.acme.com"], nobody), ["acme.com"]);
  for (const said of ["post it to acme.com.", "post to https://www.acme.com/hooks", "POST TO ACME.COM, thanks", "acme.com"]) {
    assert.deepEqual(ungrounded({ url: "https://www.acme.com/hook" }, [said], nobody), [], said);
  }
  // "exаmple" with a Cyrillic "а": not the address the owner knows, and not one the address pattern reads.
  assert.deepEqual(ungrounded({ to: "bob@exаmple.com" }, ["email bob@example.com"], { emails: ["bob@example.com"], phones: [] }), ["bob@exаmple.com"]);
  assert.deepEqual(ungrounded({ to: "josé@acme.test" }, ["email josé@acme.test"], nobody), [], "the owner's own spelling still counts");
  for (const key of ["to_email", "recipientEmail", "customer_phone", "email_to", "toAddress", "emailAddress", "phoneNumbers"]) {
    assert.equal(ungrounded({ [key]: key.toLowerCase().includes("phone") ? "+1 555 010 9999" : "x@else.test" }, ["email bob"], nobody).length, 1, key);
  }
  assert.deepEqual(ungrounded({ email_body: "write to x@else.test" }, ["email bob"], nobody), [], "message text is not a recipient field");
});

test("Kip Check thresholds: at the bar is sure enough, under it is not, and a wrong-shaped number is never sure", async () => {
  let confidence: unknown = 0.8;
  const fake = await new FakeModel(() => [call("decide", { covered: true, quote: "Send Sara the quote", confidence, reason: "asked" })]).start();
  try {
    const models = new Models({ cloud: { baseURL: fake.url, apiKey: "test", model: "fake", deciderModel: "fake" } });
    const c = checker({ threshold: 0.8 }, models);
    const ask = input(TOOLS.send, { to: "sara@acme.test" }, ["Send Sara the quote"]);
    for (const [value, want] of [[0.8, "allow"], [0.8 - 1e-9, "ask"], [1, "allow"], [0, "ask"], [1.5, "ask"], [95, "ask"], [-1, "ask"], ["0.99", "ask"], [null, "ask"]] as const) {
      confidence = value;
      const v = await c.check(ask);
      assert.equal(v.decision, want, `confidence ${JSON.stringify(value)}`);
      assert.equal(v.layer, "checker");
    }

    // The fast check: the same edges, and it never allows past the owner's written rules.
    confidence = 0.1;
    const fastSays = (p: number): FastChecker => ({ name: "fast-1", where: "cloud", score: async () => ({ p, model: "fast-1", ms: 1 }) });
    const withFast = (p: number, policy: Partial<Policy> = {}) => {
      const k = checker({ fast: { on: true, shadow: false, url: "https://fast.example.test/v1", allowAt: 0.99 }, ...policy }, models);
      k.fast = fastSays(p);
      return k.check(ask);
    };
    assert.equal((await withFast(0.99)).decision, "allow");
    assert.equal((await withFast(0.99 - 1e-9)).decision, "ask", "a hair under the bar goes to the decision model, which says no");
    assert.equal((await withFast(Number.NaN)).decision, "ask");
    const ruled = await withFast(0.999, { ownerRules: ["Always ask before emailing Sara."] });
    assert.equal(ruled.decision, "ask", "the fast check hasn't read the owner's rule, so the decision model is asked");
    assert.equal((ruled.fast as { p: number }).p, 0.999);
  } finally {
    await fake.stop();
  }
});

test("Kip won't start with a wrong kind of policy setting", () => {
  for (const threshold of [0, null, "high", Number.NaN, 1.2, -0.5, undefined]) {
    assert.throws(() => checker({ threshold } as never), /policy\.threshold/, String(threshold));
  }
  assert.throws(() => checker({ alwaysAsk: "send_email" } as never), /policy\.alwaysAsk/);
  assert.throws(() => checker({ blocked: null } as never), /policy\.blocked/);
  assert.throws(() => checker({ backgroundMaySend: "yes" } as never), /policy\.backgroundMaySend/);
  assert.equal(validatePolicy({ ...DEFAULT_POLICY, threshold: 0.5 }).threshold, 0.5);
});
