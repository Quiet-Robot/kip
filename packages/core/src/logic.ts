// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Logic rules: the owner's own if-then rules for Kip Check, written as small
// formulas and worked out by code, with no model involved.
//
// Every test inside a rule answers yes, no, or "can't tell" (three-valued
// Kleene logic: true, false, null). "Can't tell" comes up when a detail is
// there but can't be read the way the rule needs, say an amount of "call me"
// for a rule on amounts over 500, or a rule on recipients for an action that
// has none. A detail the action doesn't carry at all is a plain no: an action
// without a "status" doesn't set the status to anything. Tests combine with
// all (AND), any (OR) and not:
//
//   all   no if any part is no; otherwise can't tell if any part can't tell; otherwise yes
//   any   yes if any part is yes; otherwise can't tell if any part can't tell; otherwise no
//   not   swaps yes and no; can't tell stays can't tell
//
// How a rule's answer is used is lopsided on purpose, so "can't tell" is
// always the careful choice:
//
//   then: "block"   yes: refused.            can't tell: a person decides.
//   then: "ask"     yes or can't tell: a person decides.
//   then: "allow"   yes: runs.               can't tell: the decision model decides.
//
// An allow rule can never get past the fixed rules (money, private data,
// background sends) or the recipient check; see checker.ts.
//
// Command tests ({"command": ["git", "push"]}) read the shell commands in an
// action (see commands.ts). They too are read the careful way: inside a block
// or ask rule any one command matching is enough, inside an allow rule every
// command must match, and under a "not" the two swap.
//
// A test on an argument that holds a list (several recipients, every line's
// price) is read the same careful way: inside a block or ask rule one item
// passing is enough, inside an allow rule every item must pass, and under a
// "not" the two swap. So "refuse mail to @rival.com" still refuses when one
// of three recipients is at rival.com, and "allow mail to @acme.com" allows
// only when all of them are.
//
// A rule may carry examples: actions it must match and actions it must not.
// Kip works them out at startup and won't start if one comes out wrong, so a
// rule is tested before it ever decides anything (an idea from the match and
// not_match examples of Codex's execpolicy).
import type { Risk } from "./tools/types.ts";
import { patternProblem, patternWords, startsWithPattern, type CommandPattern, type Commands } from "./commands.ts";

export type Truth = true | false | null;

export const and = (...xs: Truth[]): Truth => (xs.includes(false) ? false : xs.includes(null) ? null : true);
export const or = (...xs: Truth[]): Truth => (xs.includes(true) ? true : xs.includes(null) ? null : false);
export const not = (x: Truth): Truth => (x === null ? null : !x);

export type Scalar = string | number | boolean;

/** A test on one argument of the action. Exactly one comparison per test. */
export interface ArgTest {
  /** The argument's name; use dots for nested ones, like "lines.0.amount", and * for the items of a list, like "items.*.unit_price". */
  arg: string;
  is?: Scalar;
  in?: Scalar[];
  contains?: string;
  startsWith?: string;
  endsWith?: string;
  matches?: string;
  over?: number;
  under?: number;
  atLeast?: number;
  atMost?: number;
  /** true: the argument is there and not empty. Never "can't tell". Every other test is a no when the argument isn't there. */
  present?: boolean;
}

export type Expr =
  | { all: Expr[] }
  | { any: Expr[] }
  | { not: Expr }
  | { tool: string | string[] }
  | { risk: Risk | Risk[] }
  | { mode: "owner" | "background" }
  | { recipients: "named" | "contacts" | "known" }
  | { ownerSaid: string | string[] }
  | { command: CommandPattern }
  | ArgTest;

export type RuleEffect = "allow" | "ask" | "block";

/** An action written out for a rule's examples. */
export interface RuleExample {
  tool: string;
  args?: Record<string, unknown>;
  /** The action's risk. Default: the risk of the action with this name. */
  risk?: Risk;
  mode?: "owner" | "background";
  /** What the owner said, for ownerSaid and recipients tests. */
  ownerSaid?: string;
}

export interface LogicRule {
  if: Expr;
  then: RuleEffect;
  /** Shown to the owner when the rule decides. For a block, say what to do instead. */
  why?: string;
  /** Actions the rule must match, and actions it must not, checked at startup. */
  examples?: { match?: RuleExample[]; notMatch?: RuleExample[] };
}

/** What a rule can look at for one action. */
export interface Facts {
  tool: string;
  risk: Risk;
  mode: "owner" | "background";
  args: Record<string, unknown>;
  ownerText: string[];
  /**
   * Where the action goes, worked out only when a rule asks.
   * null: the action has no recipients. Otherwise, whether every one of them
   * was named by the owner, is a saved contact, or is either.
   */
  recipients: () => { named: boolean; contacts: boolean; known: boolean } | null;
  /** The shell commands the action would run, each as its words: [] for none, null when code can't read them. */
  commands?: () => Commands;
}

const RISKS: Risk[] = ["read", "draft", "compute", "change", "outside", "money"];
const COMPARE = ["is", "in", "contains", "startsWith", "endsWith", "matches", "over", "under", "atLeast", "atMost", "present"] as const;
const MAX_DEPTH = 8;
const MAX_PATTERN = 200;

export class RuleError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isScalar = (v: unknown): v is Scalar => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
const strList = (v: unknown) => (typeof v === "string" ? [v] : Array.isArray(v) && v.length && v.every((x) => typeof x === "string") ? (v as string[]) : null);

/** Checks one formula's shape; throws a RuleError naming where it is wrong. */
export function validateExpr(e: unknown, where: string, depth = 0): Expr {
  if (depth > MAX_DEPTH) throw new RuleError(`${where}: rules can nest at most ${MAX_DEPTH} levels deep`);
  if (!isObj(e)) throw new RuleError(`${where}: expected an object like {"tool": "send_email"}`);
  const keys = Object.keys(e);
  if ("all" in e || "any" in e) {
    const k = "all" in e ? "all" : "any";
    if (keys.length !== 1) throw new RuleError(`${where}: "${k}" must be the only key`);
    const list = e[k];
    if (!Array.isArray(list) || !list.length) throw new RuleError(`${where}.${k}: expected a non-empty list`);
    list.forEach((x, i) => validateExpr(x, `${where}.${k}[${i}]`, depth + 1));
    return e as Expr;
  }
  if ("not" in e) {
    if (keys.length !== 1) throw new RuleError(`${where}: "not" must be the only key`);
    validateExpr(e.not, `${where}.not`, depth + 1);
    return e as Expr;
  }
  if ("tool" in e) {
    if (keys.length !== 1 || !strList(e.tool)) throw new RuleError(`${where}: "tool" takes an action name or a list of them`);
    return e as Expr;
  }
  if ("risk" in e) {
    const l = strList(e.risk);
    if (keys.length !== 1 || !l || !l.every((r) => RISKS.includes(r as Risk))) throw new RuleError(`${where}: "risk" takes one or more of ${RISKS.join(", ")}`);
    return e as Expr;
  }
  if ("mode" in e) {
    if (keys.length !== 1 || (e.mode !== "owner" && e.mode !== "background")) throw new RuleError(`${where}: "mode" is "owner" or "background"`);
    return e as Expr;
  }
  if ("recipients" in e) {
    if (keys.length !== 1 || !["named", "contacts", "known"].includes(e.recipients as string)) throw new RuleError(`${where}: "recipients" is "named", "contacts" or "known"`);
    return e as Expr;
  }
  if ("ownerSaid" in e) {
    if (keys.length !== 1 || !strList(e.ownerSaid)) throw new RuleError(`${where}: "ownerSaid" takes a word or phrase, or a list of them`);
    return e as Expr;
  }
  if ("command" in e) {
    const problem = keys.length !== 1 ? `"command" must be the only key` : patternProblem(e.command);
    if (problem) throw new RuleError(`${where}: ${problem}`);
    return e as Expr;
  }
  if ("arg" in e) {
    if (typeof e.arg !== "string" || !e.arg.trim()) throw new RuleError(`${where}: "arg" takes an argument name`);
    const ops = keys.filter((k) => k !== "arg");
    if (ops.length !== 1 || !(COMPARE as readonly string[]).includes(ops[0])) throw new RuleError(`${where}: an "arg" test needs exactly one of ${COMPARE.join(", ")}`);
    const op = ops[0];
    const v = e[op];
    const ok =
      op === "is" ? isScalar(v)
      : op === "in" ? Array.isArray(v) && v.length > 0 && v.every(isScalar)
      : op === "present" ? typeof v === "boolean"
      : ["over", "under", "atLeast", "atMost"].includes(op) ? typeof v === "number" && Number.isFinite(v)
      : typeof v === "string" && v.length > 0;
    if (!ok) throw new RuleError(`${where}.${op}: wrong kind of value`);
    if (op === "matches") {
      if ((v as string).length > MAX_PATTERN) throw new RuleError(`${where}.matches: pattern longer than ${MAX_PATTERN} characters`);
      try { new RegExp(v as string, "i"); } catch { throw new RuleError(`${where}.matches: not a valid pattern`); }
    }
    return e as Expr;
  }
  throw new RuleError(`${where}: unknown test "${keys[0] ?? ""}"`);
}

/** Checks a list of rules from kip.config.json. Throws a RuleError on the first mistake. */
export function validateRules(rules: unknown): LogicRule[] {
  if (rules === undefined || rules === null) return [];
  if (!Array.isArray(rules)) throw new RuleError(`policy.logic: expected a list of rules`);
  return rules.map((r, i) => {
    const where = `policy.logic[${i}]`;
    if (!isObj(r)) throw new RuleError(`${where}: expected {"if": ..., "then": "allow" | "ask" | "block"}`);
    const extra = Object.keys(r).filter((k) => !["if", "then", "why", "examples"].includes(k));
    if (extra.length) throw new RuleError(`${where}: unknown key "${extra[0]}"`);
    if (!["allow", "ask", "block"].includes(r.then as string)) throw new RuleError(`${where}.then: "allow", "ask" or "block"`);
    if (r.why !== undefined && typeof r.why !== "string") throw new RuleError(`${where}.why: expected text`);
    validateExpr(r.if, `${where}.if`);
    if (r.examples !== undefined) validateExamples(r.examples, `${where}.examples`);
    return r as unknown as LogicRule;
  });
}

function validateExamples(x: unknown, where: string) {
  if (!isObj(x)) throw new RuleError(`${where}: expected {"match": [...], "notMatch": [...]}`);
  const extra = Object.keys(x).filter((k) => k !== "match" && k !== "notMatch");
  if (extra.length) throw new RuleError(`${where}: unknown key "${extra[0]}" (use "match" and "notMatch")`);
  for (const k of ["match", "notMatch"] as const) {
    const list = x[k];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new RuleError(`${where}.${k}: expected a list of actions`);
    list.forEach((ex, i) => {
      const w = `${where}.${k}[${i}]`;
      if (!isObj(ex) || typeof ex.tool !== "string" || !ex.tool) throw new RuleError(`${w}: an example needs "tool", like {"tool": "send_email", "args": {"to": "sara@acme.com"}}`);
      const bad = Object.keys(ex).filter((key) => !["tool", "args", "risk", "mode", "ownerSaid"].includes(key));
      if (bad.length) throw new RuleError(`${w}: unknown key "${bad[0]}"`);
      if (ex.args !== undefined && !isObj(ex.args)) throw new RuleError(`${w}.args: expected an object`);
      if (ex.risk !== undefined && !RISKS.includes(ex.risk as Risk)) throw new RuleError(`${w}.risk: one of ${RISKS.join(", ")}`);
      if (ex.mode !== undefined && ex.mode !== "owner" && ex.mode !== "background") throw new RuleError(`${w}.mode: "owner" or "background"`);
      if (ex.ownerSaid !== undefined && typeof ex.ownerSaid !== "string") throw new RuleError(`${w}.ownerSaid: expected text`);
    });
  }
}

/**
 * Works out every rule's examples. `factsFor` turns an example into the facts
 * Kip Check would see for it. Throws a RuleError naming the first example
 * that comes out wrong.
 */
export function checkExamples(rules: LogicRule[], factsFor: (ex: RuleExample) => Facts) {
  for (const [i, rule] of rules.entries()) {
    const lean = leanOf(rule);
    for (const k of ["match", "notMatch"] as const) {
      for (const [j, ex] of (rule.examples?.[k] ?? []).entries()) {
        const got = evaluate(rule.if, factsFor(ex), lean);
        const want = k === "match";
        if (got !== want) {
          const said = got === null ? "can't tell" : got ? "matches" : "doesn't match";
          throw new RuleError(`policy.logic[${i}].examples.${k}[${j}]: the rule ${said} this example, but it should${want ? "" : "n't"} match (${describeRule(rule)})`);
        }
      }
    }
  }
}

/** The careful reading for a rule: a block or ask rule leans toward yes, an allow rule toward no. */
export const leanOf = (r: LogicRule): Lean => (r.then === "allow" ? "no" : "yes");

/**
 * The value at a dotted path, or undefined when any step is missing. A "*"
 * step goes into every item of a list: "items.*.unit_price" is the list of
 * every item's price. How a test reads a list (any item or every item)
 * depends on where it sits; see evaluate.
 */
function lookup(args: unknown, path: string[]): unknown {
  let v: unknown = args;
  for (const [i, step] of path.entries()) {
    if (step === "*" && Array.isArray(v)) {
      const rest = path.slice(i + 1);
      const out = v.map((x) => lookup(x, rest)).filter((x) => x !== undefined);
      return out.length ? out.flat() : undefined;
    }
    if (Array.isArray(v) && /^\d+$/.test(step)) v = v[Number(step)];
    else if (isObj(v) && Object.prototype.hasOwnProperty.call(v, step)) v = v[step];
    else return undefined;
  }
  return v;
}

/**
 * A number from a number or text like "$1,250.00" or "1200"; null otherwise.
 * Commas count only as thousands separators in the usual places, so text
 * that may be written another way ("1.250,00", "1,5") is not guessed at.
 */
export function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/^[$€£]\s*/, "");
  if (!/^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(s)) return null;
  return Number(s.replace(/,/g, ""));
}

const lower = (v: Scalar) => String(v).toLowerCase();
const same = (a: unknown, b: Scalar) => {
  if (typeof b === "number") { const n = toNumber(a); return n === null ? null : n === b; }
  if (typeof b === "boolean") return typeof a === "boolean" ? a === b : null;
  return isScalar(a) ? lower(a) === lower(b) : null;
};

/** One comparison on one plain value. null when the value is the wrong kind. */
function compare(v: unknown, op: string, want: unknown): Truth {
  switch (op) {
    case "is": return same(v, want as Scalar);
    case "in": return or(...(want as Scalar[]).map((w) => same(v, w)));
    case "contains": case "startsWith": case "endsWith": case "matches": {
      if (!isScalar(v) || typeof v === "boolean") return null;
      const s = lower(v);
      const w = String(want).toLowerCase();
      if (op === "contains") return s.includes(w);
      if (op === "startsWith") return s.startsWith(w);
      if (op === "endsWith") return s.endsWith(w);
      return new RegExp(String(want), "i").test(String(v));
    }
    default: {
      const n = toNumber(v);
      if (n === null) return null;
      const w = want as number;
      return op === "over" ? n > w : op === "under" ? n < w : op === "atLeast" ? n >= w : n <= w;
    }
  }
}

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Which answer is the careful one where a test sits. Most tests have one
 * reading; a test over several commands, or on an argument that holds a
 * list, has two (any or every), and takes the one that leans this way.
 */
export type Lean = "yes" | "no";

/** Works out one formula for one action: true, false, or null (can't tell). */
export function evaluate(e: Expr, f: Facts, lean: Lean = "yes"): Truth {
  if ("all" in e) return and(...e.all.map((x) => evaluate(x, f, lean)));
  if ("any" in e) return or(...e.any.map((x) => evaluate(x, f, lean)));
  if ("not" in e) return not(evaluate(e.not, f, lean === "yes" ? "no" : "yes"));
  if ("command" in e) {
    const cmds = f.commands ? f.commands() : [];
    if (cmds === null) return null;
    if (!cmds.length) return false;
    // Leaning yes: any one command is enough, read generously.
    // Leaning no: every command must match, word for word.
    const each = cmds.map((c) => startsWithPattern(c, e.command, lean === "no"));
    return lean === "yes" ? or(...each) : and(...each);
  }
  if ("tool" in e) return (typeof e.tool === "string" ? [e.tool] : e.tool).includes(f.tool);
  if ("risk" in e) return (typeof e.risk === "string" ? [e.risk] : e.risk).includes(f.risk);
  if ("mode" in e) return f.mode === e.mode;
  if ("recipients" in e) {
    const r = f.recipients();
    return r === null ? null : r[e.recipients];
  }
  if ("ownerSaid" in e) {
    const said = norm(f.ownerText.join("\n"));
    const words = typeof e.ownerSaid === "string" ? [e.ownerSaid] : e.ownerSaid;
    return words.some((w) => new RegExp(`(^|[^a-z0-9])${escape(norm(w).trim())}($|[^a-z0-9])`).test(said));
  }
  const t = e as ArgTest;
  const op = COMPARE.find((k) => k in t)!;
  const v = lookup(f.args, t.arg.split("."));
  const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
  if (op === "present") return t.present ? !empty : empty;
  if (empty) return false;
  // A list (several recipients, several lines). Leaning yes: one item passing
  // is enough. Leaning no: every item must pass.
  if (Array.isArray(v)) {
    const each = v.map((x) => compare(x, op, t[op]));
    return lean === "yes" ? or(...each) : and(...each);
  }
  return compare(v, op, t[op]);
}

export interface RuleHit {
  rule: LogicRule;
  index: number;
  value: Truth;
}

/**
 * The guard rules (block and ask) for one action, worked out in order.
 * A block rule that is surely true wins; otherwise the first block rule that
 * can't tell, or ask rule that is true or can't tell, holds it for a person.
 */
export function guard(rules: LogicRule[], f: Facts): { decision: "block" | "ask"; hit: RuleHit } | null {
  let held: RuleHit | null = null;
  for (const [index, rule] of rules.entries()) {
    if (rule.then === "allow") continue;
    const value = evaluate(rule.if, f, "yes");
    if (rule.then === "block" && value === true) return { decision: "block", hit: { rule, index, value } };
    if (value !== false && !held) held = { rule, index, value };
  }
  return held ? { decision: "ask", hit: held } : null;
}

/** The first allow rule that is surely true for this action, if any. */
export function allows(rules: LogicRule[], f: Facts): RuleHit | null {
  for (const [index, rule] of rules.entries()) {
    if (rule.then !== "allow") continue;
    if (evaluate(rule.if, f, "no") === true) return { rule, index, value: true };
  }
  return null;
}

// ---------- plain words, for the Rules page and Activity ----------

const quote = (v: Scalar) => (typeof v === "string" ? `“${v}”` : String(v));
const orList = (xs: string[]) => (xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);
const OPS: Record<string, string> = { is: "is", contains: "contains", startsWith: "starts with", endsWith: "ends with", matches: "matches", over: "is over", under: "is under", atLeast: "is at least", atMost: "is at most" };
const RECIP: Record<string, string> = { named: "named by you", contacts: "saved contacts", known: "named by you or saved contacts" };

/** A formula in plain words: "the action is send_email and to ends with “@acme.com”". */
export function describe(e: Expr): string {
  const part = (x: Expr) => {
    const s = describe(x);
    return "all" in x || "any" in x ? `(${s})` : s;
  };
  if ("all" in e) return e.all.map(part).join(" and ");
  if ("any" in e) return e.any.map(part).join(" or ");
  if ("not" in e) return `it's not so that ${part(e.not)}`;
  if ("tool" in e) return `the action is ${orList(typeof e.tool === "string" ? [e.tool] : e.tool)}`;
  if ("risk" in e) {
    const list = orList(typeof e.risk === "string" ? [e.risk] : e.risk);
    return `the action is ${/^[aeiou]/.test(list) ? "an" : "a"} ${list} step`;
  }
  if ("mode" in e) return e.mode === "background" ? "it is scheduled or automatic work" : "you asked for it in chat";
  if ("recipients" in e) return `everyone it goes to is ${RECIP[e.recipients]}`;
  if ("command" in e) {
    const words = patternWords(e.command).map((w) => (typeof w === "string" ? w : `(${w.join(" or ")})`)).join(" ");
    return `it runs a command starting “${words}”`;
  }
  if ("ownerSaid" in e) return `you said ${orList((typeof e.ownerSaid === "string" ? [e.ownerSaid] : e.ownerSaid).map((w) => quote(w)))}`;
  const t = e as ArgTest;
  const op = COMPARE.find((k) => k in t)!;
  if (op === "present") return t.present ? `${t.arg} is filled in` : `${t.arg} is empty`;
  if (op === "in") return `${t.arg} is ${orList((t.in as Scalar[]).map(quote))}`;
  return `${t.arg} ${OPS[op]} ${quote(t[op] as Scalar)}`;
}

/** A whole rule in plain words: "If ..., refuse it." */
export function describeRule(r: LogicRule): string {
  const then = r.then === "block" ? "refuse it" : r.then === "ask" ? "ask a person" : "let it run";
  return `If ${describe(r.if)}, ${then}.`;
}
