// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Apprentice mode: Kip watches a business before it does anything for it.
//
// With apprentice mode on, Kip works as usual, but only looks things up and
// calculates. Every other action (a draft, a change to a record, a message,
// a payment) is refused by the policy engine before any other rule, model or
// person is asked (see Checker.fixedRules), so no approval card can let one
// through. Kip still works out what it WOULD have done with each refused
// action, by running the normal Kip Check on the side, and writes that here,
// in the business's own database.
//
// Each day the owner answers a few one-tap questions about those actions
// ("I would have done this on my own. Was that OK?"). Code (no model) then
// turns the log and the answers into a starter setup the owner approves item
// by item: action settings, owner rules (money limits, known payees),
// contacts, memory facts, repeated jobs, documents to index and plugins.
// Going live means turning apprentice mode off in kip.config.json.
//
// Nothing here leaves the business. See docs/APPRENTICE.md.
import { createHash } from "node:crypto";
import { all, newId, now, one, run, type Db } from "./db.ts";
import type { Audit } from "./audit.ts";
import type { Verdict } from "./checker.ts";
import { recipientsOf } from "./checker.ts";
import type { LogicRule } from "./logic.ts";
import type { Risk, Tool } from "./tools/types.ts";

export interface ApprenticeSettings {
  on: boolean;
  /**
   * How Kip works out what it would have done: "full" runs the whole Kip
   * Check (the decision model included) on the side; "code" asks no model and
   * records only what the policy engine would decide, so it costs nothing.
   */
  judge: "full" | "code";
  /** Questions shown per day on the Apprentice page. */
  questionsPerDay: number;
  /** Risk levels that still run in apprentice mode. Only "read" and "compute" may be listed. */
  runs: Risk[];
  /**
   * Kip's own email drafts (draft_email, kept in Kip's Outbox) still get
   * written, so the owner can see what Kip would have said. They can't be
   * sent while Kip is an apprentice. Drafts through a plugin, which can land
   * in a real mailbox, are always refused.
   */
  internalDrafts: boolean;
}

export const DEFAULT_APPRENTICE: ApprenticeSettings = { on: false, judge: "full", questionsPerDay: 3, runs: ["read", "compute"], internalDrafts: true };

/** Drafts that stay inside Kip's own database: the built-in email draft only. */
const INTERNAL_DRAFTS = ["draft_email"];

/** Risk levels that may ever run while Kip only watches: they change nothing and reach no one. */
const SAFE_RISKS: Risk[] = ["read", "compute"];

export class ApprenticeError extends Error {}

/** `apprentice` in kip.config.json: true, false, or the settings. KIP_APPRENTICE=1 in .env turns it on too. */
export function apprenticeSettings(v: boolean | Partial<ApprenticeSettings> | undefined, env: Record<string, string | undefined> = {}): ApprenticeSettings {
  const fromEnv = env.KIP_APPRENTICE === "1" || env.KIP_APPRENTICE === "true";
  if (v === undefined || typeof v === "boolean") return { ...DEFAULT_APPRENTICE, on: v === true || fromEnv };
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ApprenticeError("apprentice: true, false, or { \"on\": true, ... }");
  const s = { ...DEFAULT_APPRENTICE, on: true, ...v };
  if (typeof s.on !== "boolean") throw new ApprenticeError("apprentice.on: true or false");
  if (s.judge !== "full" && s.judge !== "code") throw new ApprenticeError("apprentice.judge: \"full\" or \"code\"");
  if (!Number.isInteger(s.questionsPerDay) || s.questionsPerDay < 1 || s.questionsPerDay > 20) throw new ApprenticeError("apprentice.questionsPerDay: a whole number from 1 to 20");
  if (typeof s.internalDrafts !== "boolean") throw new ApprenticeError("apprentice.internalDrafts: true or false");
  if (!Array.isArray(s.runs) || !s.runs.every((r) => SAFE_RISKS.includes(r))) throw new ApprenticeError("apprentice.runs: only \"read\" and \"compute\" can run while Kip is an apprentice");
  if (fromEnv) s.on = true;
  return s;
}

/** The owner's answer to "what should Kip do with this next time?" */
export type Answer = "auto" | "ask" | "never";
export const ANSWERS: Answer[] = ["auto", "ask", "never"];

export interface LogEntry {
  id: string;
  run_id: string | null;
  job: string | null;
  tool: string;
  source: string;
  risk: Risk;
  summary: string;
  args: string;
  recipients: string;
  would: "allow" | "ask" | "block";
  would_layer: string;
  would_reason: string;
  would_quote: string | null;
  would_confidence: number | null;
  answer: Answer | null;
  answered_by: string | null;
  answered_at: string | null;
  note: string | null;
  created_at: string;
}

export interface Question {
  id: string;
  /** What Kip would have done, in plain words, as the owner reads it. */
  text: string;
  summary: string;
  would: LogEntry["would"];
  risk: Risk;
  reason: string;
  /** The three answers, labelled for this question. */
  options: { answer: Answer; label: string }[];
}

const LABELS: Record<LogEntry["would"], Record<Answer, string>> = {
  allow: { auto: "Fine on its own", ask: "Ask me first", never: "Never do this" },
  ask: { auto: "Just do it next time", ask: "Keep asking me", never: "Never do this" },
  block: { auto: "Should have just done it", ask: "Should have asked me", never: "Right, refuse it" },
};
/** Payments always ask a person, so "just do it" isn't on offer: the answer says whether the payment was right. */
const MONEY_LABELS: Record<Answer, string> = { auto: "Yes, a payment I'd make", ask: "I'd want to check it first", never: "Never pay this" };

export function questionOf(e: LogEntry): Question {
  if (e.risk === "money") {
    const text = `I would have ${e.would === "block" ? "refused" : "asked you about"} this payment: ${e.summary}. Was it one you'd make?`;
    return { id: e.id, text, summary: e.summary, would: e.would, risk: e.risk, reason: e.would_reason, options: ANSWERS.map((a) => ({ answer: a, label: MONEY_LABELS[a] })) };
  }
  const text = e.would === "allow"
    ? `I would have done this on my own: ${e.summary}. Was that OK?`
    : e.would === "ask"
      ? `I would have asked you about this: ${e.summary}. What should I do next time?`
      : `I would have refused this: ${e.summary} (${e.would_reason}). Right call?`;
  return { id: e.id, text, summary: e.summary, would: e.would, risk: e.risk, reason: e.would_reason, options: ANSWERS.map((a) => ({ answer: a, label: LABELS[e.would][a] })) };
}

export type RecKind = "action" | "rule" | "contact" | "memory" | "job" | "document" | "plugin";

export interface Recommendation {
  id: string;
  kind: RecKind;
  title: string;
  why: string;
  status: "new" | "approved" | "dismissed";
  /** What approving does. For a rule, the rule to add to policy.logic. */
  change:
    | { type: "tool_mode"; tool: string; mode: "ask" | "off" }
    | { type: "logic"; rule: LogicRule }
    | { type: "contact"; email?: string; phone?: string }
    | { type: "note"; text: string }
    | { type: "info"; detail: string };
}

/** What approving a recommendation needs from the rest of Kip. */
export interface ApplyHooks {
  setToolMode(tool: string, mode: "ask" | "off", by: string): { ok: boolean; message: string };
}

/** Free plugins in packages/plugins, by the actions they bring. */
const PLUGIN_ACTIONS: Record<string, string[]> = {
  email: ["list_email_folders", "list_emails", "read_email", "save_attachment", "send_email", "reply", "mark_email", "move_email"],
  calendar: ["list_appointments", "find_open_times", "book_appointment", "move_appointment", "cancel_appointment"],
  documents: ["list_files", "read_file", "list_form_fields", "fill_form", "create_document"],
  invoices: ["make_invoice", "list_invoices", "mark_invoice_paid", "cancel_invoice"],
  spreadsheets: ["list_spreadsheets", "read_spreadsheet", "find_rows", "add_row", "update_row", "create_spreadsheet"],
};

const PAYEE_KEYS = ["payee", "vendor", "pay_to", "payto", "recipient", "to", "customer", "client", "name"];
const AMOUNT_KEYS = ["amount", "total", "sum", "value", "price"];
const TARGET_KEYS = ["path", "file", "filename", "folder", "spreadsheet", "document", "mailbox"];

const pickString = (args: Record<string, unknown>, keys: string[]): [string, string] | null => {
  for (const k of keys) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return [k, v.trim()];
  }
  return null;
};
const pickNumber = (args: Record<string, unknown>, keys: string[]): [string, number] | null => {
  for (const k of keys) {
    const v = args[k];
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : NaN;
    if (Number.isFinite(n)) return [k, n];
  }
  return null;
};
const recId = (kind: RecKind, key: string) => `rec_${createHash("sha256").update(`${kind}:${key}`).digest("hex").slice(0, 16)}`;
const day = (iso: string) => iso.slice(0, 10);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** Rounds a limit up to a figure an owner would write: 1,250 becomes 1,500, 8,200 becomes 9,000. */
const roundUp = (n: number) => {
  const step = n >= 10000 ? 1000 : n >= 1000 ? 500 : n >= 100 ? 50 : 10;
  return Math.ceil(n / step) * step;
};

export class Apprentice {
  constructor(private db: Db, private audit: Audit, public readonly settings: ApprenticeSettings) {}

  get on() { return this.settings.on; }

  /** True when this action is refused while Kip only watches. */
  refuses(tool: Pick<Tool, "risk" | "source" | "spec">) {
    if (!this.settings.on || this.settings.runs.includes(tool.risk)) return false;
    // Kip's own Outbox draft: written, never sent (sending is refused here too).
    if (tool.risk === "draft" && this.settings.internalDrafts && (tool.source ?? "built-in") === "built-in" && INTERNAL_DRAFTS.includes(tool.spec.name)) return false;
    return true;
  }

  /** Writes what Kip would have done with an action the apprentice block refused. */
  record(e: { runId: string; job: string; tool: Tool; realArgs: Record<string, unknown>; wouldBe: Verdict }): string {
    const id = newId("ap_log");
    const r = recipientsOf(e.realArgs, e.tool.recipientArgs);
    const w = e.wouldBe;
    run(this.db,
      `insert into apprentice_log (id, run_id, job, tool, source, risk, summary, args, recipients, would, would_layer, would_reason, would_quote, would_confidence, created_at)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, e.runId, e.job, e.tool.spec.name, e.tool.source ?? "built-in", e.tool.risk, e.tool.describe(e.realArgs), JSON.stringify(e.realArgs),
      JSON.stringify([...r.emails, ...r.phones]), w.decision, w.layer, w.reason, w.quote ?? null, typeof w.confidence === "number" ? w.confidence : null, now());
    this.audit.log("apprentice.logged", { id, tool: e.tool.spec.name, risk: e.tool.risk, would: w.decision, layer: w.layer }, { runId: e.runId, actor: "checker" });
    return id;
  }

  /** Counts what Kip looked at, so the report can suggest documents to index. */
  recordRead(tool: Tool, realArgs: Record<string, unknown>) {
    const t = pickString(realArgs, TARGET_KEYS);
    const target = t ? t[1].slice(0, 300) : "";
    const stamp = now();
    run(this.db,
      `insert into apprentice_reads (tool, target, source, count, days, first_at, last_at) values (?,?,?,1,?,?,?)
       on conflict(tool, target) do update set count = count + 1,
         days = case when instr(days, ?) > 0 then days else days || ',' || ? end, last_at = excluded.last_at`,
      tool.spec.name, target, tool.source ?? "built-in", day(stamp), stamp, stamp, day(stamp), day(stamp));
  }

  /** Kip asked for an action it doesn't have: the report may suggest a plugin. */
  recordMissing(name: string) {
    run(this.db, "insert into apprentice_reads (tool, target, source, count, days, first_at, last_at) values (?, '', 'missing', 1, ?, ?, ?) on conflict(tool, target) do update set count = count + 1, last_at = excluded.last_at",
      name, day(now()), now(), now());
  }

  entries(opts: { limit?: number; unanswered?: boolean } = {}): LogEntry[] {
    return all<LogEntry>(this.db, `select * from apprentice_log ${opts.unanswered ? "where answer is null" : ""} order by created_at desc limit ?`, opts.limit ?? 500);
  }

  /**
   * Today's questions: unanswered entries, money first, then what Kip would
   * have done on its own, then what it would have asked about, then refusals.
   * Answers already given today count toward the day's number.
   */
  questions(at = now()): Question[] {
    const answeredToday = one<{ n: number }>(this.db, "select count(*) as n from apprentice_log where answered_at like ?", `${day(at)}%`)!.n;
    const left = Math.max(0, this.settings.questionsPerDay - answeredToday);
    if (!left) return [];
    const rows = all<LogEntry>(this.db,
      `select * from apprentice_log where answer is null order by
         case when risk = 'money' then 0 when would = 'allow' then 1 when would = 'ask' then 2 else 3 end, created_at desc`);
    // One question per kind of action and recipient, so a busy day doesn't ask the same thing three times.
    const seen = new Set<string>();
    const picked: LogEntry[] = [];
    for (const r of rows) {
      const k = `${r.tool}|${r.recipients}|${r.would}`;
      if (seen.has(k)) continue;
      seen.add(k);
      picked.push(r);
      if (picked.length >= left) break;
    }
    return picked.map(questionOf);
  }

  answer(id: string, answer: Answer, by: string, note?: string): { ok: boolean; message: string } {
    if (!ANSWERS.includes(answer)) return { ok: false, message: "Answer auto, ask or never." };
    const e = one<LogEntry>(this.db, "select * from apprentice_log where id = ?", id);
    if (!e) return { ok: false, message: "No such entry." };
    const text = note?.trim().slice(0, 500) || null;
    run(this.db, "update apprentice_log set answer = ?, answered_by = ?, answered_at = ?, note = ? where id = ?", answer, by, now(), text, id);
    this.audit.log("apprentice.answered", { id, tool: e.tool, would: e.would, answer, note: !!text }, { actor: `person:${by}` });
    return { ok: true, message: "Thanks, noted." };
  }

  stats() {
    const n = (sql: string) => one<{ n: number }>(this.db, sql)!.n;
    return {
      logged: n("select count(*) as n from apprentice_log"),
      answered: n("select count(*) as n from apprentice_log where answer is not null"),
      reads: n("select coalesce(sum(count), 0) as n from apprentice_reads where source != 'missing'"),
      days: n("select count(distinct substr(created_at, 1, 10)) as n from apprentice_log"),
      since: one<{ at: string | null }>(this.db, "select min(created_at) as at from apprentice_log")!.at,
    };
  }

  /**
   * The starter setup, worked out by code from the log and the answers. Each
   * item keeps its id between visits, so its Approve or Dismiss sticks.
   * Money is never turned into "runs on its own": money always asks a person
   * (a fixed rule), so the report only adds limits around it.
   */
  recommendations(tools: Tool[] = []): Recommendation[] {
    const recs: Omit<Recommendation, "status">[] = [];
    const answered = all<LogEntry>(this.db, "select * from apprentice_log where answer is not null order by created_at");
    const byTool = new Map<string, LogEntry[]>();
    for (const e of answered) byTool.set(e.tool, [...(byTool.get(e.tool) ?? []), e]);

    // Action settings: turn off what the owner always refused, always ask for what they want to see.
    for (const [tool, list] of byTool) {
      const answers = list.map((e) => e.answer!);
      const risk = list[0].risk;
      if (answers.every((a) => a === "never")) {
        recs.push({ id: recId("action", `${tool}:off`), kind: "action", title: `Turn off "${tool}"`, why: `You said "never" ${plural(answers.length, "time")} when Kip would have used it.`, change: { type: "tool_mode", tool, mode: "off" } });
      } else if (risk !== "money" && answers.includes("ask") && !answers.includes("never")) {
        recs.push({ id: recId("action", `${tool}:ask`), kind: "action", title: `Always ask before "${tool}"`, why: `You wanted to be asked ${plural(answers.filter((a) => a === "ask").length, "time")}.`, change: { type: "tool_mode", tool, mode: "ask" } });
      }
    }

    // Owner rules for money: known payees, payees to refuse, and a ceiling.
    const money = answered.filter((e) => e.risk === "money");
    const moneyTools = [...new Set(money.map((e) => e.tool))];
    for (const tool of moneyTools) {
      const list = money.filter((e) => e.tool === tool).map((e) => ({ e, args: JSON.parse(e.args) as Record<string, unknown> }));
      const payee = (a: Record<string, unknown>) => pickString(a, PAYEE_KEYS);
      const okPayees = new Map<string, string>();
      const badPayees = new Map<string, string>();
      for (const { e, args } of list) {
        const p = payee(args);
        if (!p) continue;
        (e.answer === "never" ? badPayees : okPayees).set(p[1], p[0]);
      }
      for (const [name] of okPayees) badPayees.delete(name);
      if (okPayees.size) {
        const key = [...okPayees.values()][0];
        const names = [...okPayees.keys()].sort();
        recs.push({
          id: recId("rule", `${tool}:payees:${names.join("|")}`), kind: "rule", title: `Known payees for "${tool}": ${names.join(", ")}`,
          why: "You were happy with payments to these. A payment to anyone else is refused, so a look-alike invoice can't slip in. Every payment still asks you.",
          change: { type: "logic", rule: { if: { all: [{ tool }, { not: { arg: key, in: names } }] }, then: "block", why: `Only known payees: ${names.join(", ")}.` } as LogicRule },
        });
      }
      for (const [name, key] of badPayees) {
        recs.push({
          id: recId("rule", `${tool}:never:${name}`), kind: "rule", title: `Refuse payments to ${name}`, why: "You said Kip should never pay them.",
          change: { type: "logic", rule: { if: { all: [{ tool }, { arg: key, is: name }] }, then: "block", why: `The owner said never to pay ${name}.` } as LogicRule },
        });
      }
      const amounts = list.filter(({ e }) => e.answer !== "never").map(({ args }) => pickNumber(args, AMOUNT_KEYS)).filter((x): x is [string, number] => !!x);
      if (amounts.length) {
        const [key] = amounts[0];
        const top = Math.max(...amounts.map(([, n]) => n));
        const limit = roundUp(top * 1.5);
        recs.push({
          id: recId("rule", `${tool}:over:${limit}`), kind: "rule", title: `Refuse "${tool}" over $${limit.toLocaleString("en-US")}`,
          why: `The largest one you were OK with was $${top.toLocaleString("en-US")}. Anything well above that is refused; you can still do it yourself.`,
          change: { type: "logic", rule: { if: { all: [{ tool }, { arg: key, over: limit }] }, then: "block", why: `Over the $${limit.toLocaleString("en-US")} limit set in apprentice mode.` } as LogicRule },
        });
      }
    }

    // Owner rules for changes the owner OK'd again and again (never money, never sends).
    for (const [tool, list] of byTool) {
      if (list[0].risk !== "change" && list[0].risk !== "draft") continue;
      if (list.length >= 2 && list.every((e) => e.answer === "auto")) {
        recs.push({
          id: recId("rule", `${tool}:allow`), kind: "rule", title: `Let Kip "${tool}" when you ask for it`,
          why: `You said it was fine on its own all ${list.length} times.`,
          change: { type: "logic", rule: { if: { tool }, then: "allow", why: "OK'd in apprentice mode." } as LogicRule },
        });
      }
    }

    // Contacts: people the owner was happy for Kip to write to.
    const okRecipients = new Map<string, number>();
    for (const e of answered) {
      if (e.answer !== "auto" || e.risk !== "outside") continue;
      for (const r of JSON.parse(e.recipients) as string[]) okRecipients.set(r, (okRecipients.get(r) ?? 0) + 1);
    }
    const known = this.knownAddresses();
    for (const [who, count] of okRecipients) {
      if (known.has(who)) continue;
      const email = who.includes("@") ? who : undefined;
      recs.push({ id: recId("contact", who), kind: "contact", title: `Save ${who} as a contact`, why: `You were happy for Kip to write to them ${plural(count, "time")}.`, change: email ? { type: "contact", email } : { type: "contact", phone: who } });
    }

    // Memory facts: what Kip tried to remember, and the owner's own notes on answers.
    for (const e of answered) {
      if (e.tool === "remember" && e.answer !== "never") {
        const fact = String((JSON.parse(e.args) as { fact?: unknown }).fact ?? "").trim();
        if (fact) recs.push({ id: recId("memory", fact), kind: "memory", title: `Remember: ${fact}`, why: "Kip wanted to keep this, and you didn't say no.", change: { type: "note", text: fact } });
      }
      if (e.note) recs.push({ id: recId("memory", `note:${e.id}`), kind: "memory", title: `Remember: ${e.note}`, why: `Your note on "${e.summary}".`, change: { type: "note", text: e.note } });
    }

    // Repeated jobs: the same set of actions in runs on 3 or more different days.
    const runs = all<{ run_id: string; job: string | null; tools: string; d: string }>(this.db,
      "select run_id, job, group_concat(distinct tool) as tools, min(substr(created_at, 1, 10)) as d from apprentice_log where run_id is not null group by run_id");
    const shapes = new Map<string, Set<string>>();
    for (const r of runs) {
      const key = `${r.job ?? "ask"}|${r.tools.split(",").sort().join(",")}`;
      shapes.set(key, (shapes.get(key) ?? new Set()).add(r.d));
    }
    for (const [key, days] of shapes) {
      if (days.size < 3) continue;
      const [job, list] = key.split("|");
      recs.push({ id: recId("job", key), kind: "job", title: `Make a ready-made job for: ${list.split(",").join(", ")}`, why: `Kip did this same work on ${days.size} different days (${job === "ask" ? "from Ask Kip" : `job "${job}"`}). A saved job or schedule does it the same way each time.`, change: { type: "info", detail: `Add a schedule or a plugin job that runs these actions: ${list}.` } });
    }

    // Documents read again and again through an integration, which the documents search can't find yet.
    const reads = all<{ tool: string; target: string; source: string; count: number; days: string }>(this.db,
      "select * from apprentice_reads where source not in ('built-in', 'missing') and target != '' and count >= 2 order by count desc limit 20");
    for (const r of reads) {
      recs.push({ id: recId("document", `${r.tool}:${r.target}`), kind: "document", title: `Index ${r.target}`, why: `Kip read it ${plural(r.count, "time")} through ${r.source}. In the documents folder, Kip's search finds it straight away.`, change: { type: "info", detail: `Copy ${r.target} into the documents folder.` } });
    }

    // Plugins: actions Kip asked for that it doesn't have.
    const have = new Set(tools.map((t) => t.spec.name));
    const missing = all<{ tool: string; count: number }>(this.db, "select tool, count from apprentice_reads where source = 'missing' order by count desc");
    for (const m of missing) {
      const base = m.tool.includes("__") ? m.tool.slice(m.tool.lastIndexOf("__") + 2) : m.tool;
      const plugin = Object.entries(PLUGIN_ACTIONS).find(([, names]) => names.includes(base))?.[0];
      if (plugin && [...have].some((h) => h.startsWith(`${plugin}__`))) continue;
      recs.push(plugin
        ? { id: recId("plugin", plugin), kind: "plugin", title: `Turn on the free ${plugin} plugin`, why: `Kip reached for "${base}" ${plural(m.count, "time")}, which the ${plugin} plugin has.`, change: { type: "info", detail: `Add { "use": "${plugin}" } to integrations in kip.config.json (see docs/PLUGINS.md).` } }
        : { id: recId("plugin", m.tool), kind: "plugin", title: `Kip needed "${m.tool}"`, why: `Kip reached for it ${plural(m.count, "time")}, and no plugin here has it.`, change: { type: "info", detail: "A custom integration could add it (see packages/integrations)." } });
    }

    // One of each, newest status from the table.
    const uniq = new Map(recs.map((r) => [r.id, r]));
    const status = new Map(all<{ id: string; status: Recommendation["status"] }>(this.db, "select id, status from apprentice_recs").map((r) => [r.id, r.status]));
    return [...uniq.values()].map((r) => ({ ...r, status: status.get(r.id) ?? "new" }));
  }

  /** The owner approves or dismisses one item of the report. Approving applies what Kip can apply itself. */
  decide(id: string, approve: boolean, by: string, hooks: ApplyHooks, tools: Tool[] = []): { ok: boolean; message: string } {
    const rec = this.recommendations(tools).find((r) => r.id === id);
    if (!rec) return { ok: false, message: "That suggestion is no longer in the report." };
    if (rec.status !== "new") return { ok: false, message: `Already ${rec.status}.` };
    let message = approve ? "Approved." : "Dismissed.";
    if (approve) {
      const c = rec.change;
      if (c.type === "tool_mode") {
        const res = hooks.setToolMode(c.tool, c.mode, by);
        if (!res.ok) return res;
        message = "Saved on the Rules page.";
      } else if (c.type === "contact") {
        const name = c.email ?? c.phone!;
        run(this.db, "insert into contacts (id, name, email, phone, notes, created_at, verified) values (?,?,?,?,?,?,1)",
          newId("ct"), name, c.email ?? null, c.phone ?? null, `Approved in apprentice mode by ${by}`, now());
        message = "Saved as a contact.";
      } else if (c.type === "note") {
        run(this.db, "insert into notes (id, text, source_quote, created_at) values (?,?,?,?)", newId("nt"), c.text, `approved in apprentice mode by ${by}`, now());
        message = "Kip will remember it.";
      } else if (c.type === "logic") {
        message = "Approved. Add the rule below to policy.logic in kip.config.json; Kip tests it when it starts.";
      }
    }
    run(this.db, "insert into apprentice_recs (id, kind, title, status, decided_by, decided_at) values (?,?,?,?,?,?) on conflict(id) do update set status = excluded.status, decided_by = excluded.decided_by, decided_at = excluded.decided_at",
      id, rec.kind, rec.title, approve ? "approved" : "dismissed", by, now());
    this.audit.log(approve ? "apprentice.approved" : "apprentice.dismissed", { id, kind: rec.kind, title: rec.title }, { actor: `person:${by}` });
    return { ok: true, message };
  }

  private knownAddresses() {
    const rows = all<{ email: string | null; phone: string | null }>(this.db, "select email, phone from contacts where verified = 1");
    return new Set(rows.flatMap((r) => [r.email?.toLowerCase(), r.phone?.replace(/\D/g, "").slice(-10)].filter((x): x is string => !!x)));
  }
}
