// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// What a person needs next to a draft before they OK it: the message it
// answers, and where its numbers came from. Both are rebuilt from what Kip
// actually read during the run (its tool calls), never from what the model
// says it read, so a made-up price shows up as "not in your documents".
import { DataRules } from "../datarules.ts";
import { one, type Db } from "../db.ts";
import type { RunRow } from "../engine.ts";

export interface OriginalEmail { from: string; name: string; to?: string; date?: string; subject: string; body: string; where: string }
export interface SourceLine { file: string; line: string }
export type Figure =
  | { amount: string; kind: "found"; sources: SourceLine[] }
  | { amount: string; kind: "math"; how: string }
  | { amount: string; kind: "unknown" };
export interface DraftContext { original?: OriginalEmail; figures: Figure[]; read: string[] }

interface Seen { where: string; text: string; file?: string }
type Block = { type: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; content?: unknown; text?: string };
type Message = { role: string; content: string | Block[] };

const READ_TOOLS = /(^|__)(read_document|search_documents)$/;
const SKIP_TOOLS = /(^|__)(list_documents|draft_email|send_email|reply|calculate|remember|save_contact|run_code)$/;
const resultText = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "")).join("\n") : "";

/** Everything Kip saw in a run: the outside message it started from, documents it read, and other tools' answers. */
function seenIn(db: Db, r: RunRow): { seen: Seen[]; math: { expr: string; value: number }[] } {
  let messages: Message[] = [];
  let redactions: Record<string, string> = {};
  try { messages = JSON.parse(r.messages); redactions = JSON.parse(r.redactions ?? "{}"); } catch { /* an old or broken row: show nothing extra */ }
  const restore = (s: string) => DataRules.restore(s, redactions) as string;
  const seen: Seen[] = [];
  const math: { expr: string; value: number }[] = [];
  const files = new Set<string>();
  const addFile = (path: string) => {
    if (!path || files.has(path)) return;
    files.add(path);
    // The owner's own copy, not the model's: on a cloud run the model may only have seen it with private values hidden.
    const row = one<{ body: string }>(db, "select body from docs where path = ?", path);
    if (row) seen.push({ where: path, text: row.body, file: path });
  };
  const first = messages[0];
  const opening = typeof first?.content === "string" ? first.content : "";
  const outside = /<untrusted_data source="outside">\n([\s\S]*?)\n<\/untrusted_data>/.exec(opening);
  if (outside) seen.push({ where: "the message Kip was given", text: restore(outside[1]) });

  const calls = new Map<string, Block>();
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type === "tool_use" && b.id) calls.set(b.id, b);
      if (b.type !== "tool_result" || !b.tool_use_id) continue;
      const call = calls.get(b.tool_use_id);
      const name = call?.name ?? "";
      const text = restore(resultText(b.content));
      if (/(^|__)calculate$/.test(name)) {
        const m2 = /^(.*) = (-?[\d.]+)$/.exec(text.trim());
        if (m2) math.push({ expr: m2[1], value: Number(m2[2]) });
      } else if (/(^|__)read_document$/.test(name)) {
        addFile(String(call?.input?.path ?? ""));
      } else if (/(^|__)search_documents$/.test(name)) {
        for (const p of text.matchAll(/^\d+\. (.+)$/gm)) addFile(p[1].trim());
      } else if (name && !SKIP_TOOLS.test(name) && !READ_TOOLS.test(name) && text && !text.startsWith("[Withheld")) {
        seen.push({ where: name.replace(/^.*__/, "").replace(/_/g, " "), text });
      }
    }
  }
  return { seen, math };
}

const addressOf = (s: string) => (/<([^>]+)>/.exec(s)?.[1] ?? s).trim().toLowerCase();
const nameOf = (s: string) => (/^\s*"?([^"<]+?)"?\s*</.exec(s)?.[1] ?? s).trim();

/** Reads "From: … / Subject: … / blank line / body" text, as inbox files and the email plugin give it. */
export function parseEmail(text: string, where = ""): OriginalEmail | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const head: Record<string, string> = {};
  let i = 0;
  if (/^Email #\d+/.test(lines[0] ?? "")) i++;
  for (; i < lines.length && i < 20; i++) {
    const m = /^(From|To|Cc|Date|Subject|Reply to|Attachments):\s*(.*)$/i.exec(lines[i]);
    if (!m) break;
    head[m[1].toLowerCase()] = m[2].trim();
  }
  if (!head.from || (lines[i] ?? "").trim() !== "") return null;
  const body = lines.slice(i + 1)
    .filter((l) => !/^--- (Email text below|End of email text)/.test(l))
    .join("\n").trim()
    // Plain-text email is hard-wrapped at about 72 characters; rejoin those lines so it reads like the sender wrote it.
    // Short lines ("Thanks,\nPaula") and lists keep their breaks.
    .split(/\n{2,}/).map((para) => para.split("\n").reduce((out, line, i, all) => {
      const prev = all[i - 1];
      const joins = prev !== undefined && prev.length >= 60 && !/^\s*([-*•>]|\d+[.)])\s/.test(line);
      return i === 0 ? line : out + (joins ? " " : "\n") + line;
    }, "")).join("\n\n");
  const from = head["reply to"] || head.from;
  return { from: head.from, name: nameOf(from), to: head.to, date: head.date, subject: head.subject ?? "", body, where };
}

const MONEY = /\$\s?\d[\d,]*(?:\.\d{1,2})?/g;
const toNumber = (s: string) => Number(s.replace(/[$,\s]/g, ""));
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** Where each dollar figure in a draft came from: a line in a document Kip read, Kip's own math, or nowhere Kip looked. */
export function figuresFor(body: string, sources: Seen[], math: { expr: string; value: number }[]): Figure[] {
  const amounts = [...new Set((body.match(MONEY) ?? []).map((a) => toNumber(a)))].filter((n) => Number.isFinite(n));
  const lines = sources.flatMap((s) => s.text.split("\n").map((line) => ({ file: s.where, line: line.replace(/^\s*(?:[-*•]|\d+[.)]|#+)\s*/, "").trim() }))).filter((l) => l.line);
  const found = new Map<number, SourceLine[]>();
  for (const n of amounts) {
    const hits = lines.filter((l) => (l.line.match(MONEY) ?? []).some((a) => toNumber(a) === n));
    if (hits.length) found.set(n, hits.slice(0, 2));
  }
  const known = [...found.keys()];
  const sumOf = (n: number): number[] | null => {
    for (let a = 0; a < known.length; a++) for (let b = a + 1; b < known.length; b++) {
      if (Math.abs(known[a] + known[b] - n) < 0.005) return [known[a], known[b]];
      for (let c = b + 1; c < known.length; c++) if (Math.abs(known[a] + known[b] + known[c] - n) < 0.005) return [known[a], known[b], known[c]];
    }
    return null;
  };
  return amounts.map((n): Figure => {
    const f = found.get(n);
    if (f) return { amount: money(n), kind: "found", sources: f };
    const calc = math.find((m) => Math.abs(m.value - n) < 0.005);
    if (calc) return { amount: money(n), kind: "math", how: calc.expr.replace(/\b\d{4,}\b/g, (d) => Number(d).toLocaleString("en-US")) };
    const parts = sumOf(n);
    if (parts) return { amount: money(n), kind: "math", how: parts.map(money).join(" + ") };
    return { amount: money(n), kind: "unknown" };
  });
}

/** The message a draft answers and the sources behind it, from the run that wrote it. */
export function draftContext(db: Db, r: RunRow | undefined, draft: { to: string; subject: string; body: string }): DraftContext {
  if (!r) return { figures: [], read: [] };
  const { seen, math } = seenIn(db, r);
  const emails = seen.map((s) => ({ s, e: parseEmail(s.text, s.where) }));
  const to = addressOf(draft.to);
  const subject = draft.subject.replace(/^(re|fwd?):\s*/i, "").trim().toLowerCase();
  const match = emails.find(({ e }) => e && to && addressOf(e.from) === to)
    ?? emails.find(({ e }) => e && subject && e.subject.trim().toLowerCase() === subject);
  const others = seen.filter((s) => !emails.some(({ s: x, e }) => x === s && e));
  return {
    original: match?.e ?? undefined,
    figures: figuresFor(draft.body, others, math),
    read: seen.filter((s) => s.file).map((s) => s.file!),
  };
}
