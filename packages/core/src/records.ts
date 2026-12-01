// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The record check (part of Kip Check's layer 2, code only, can only ask).
//
// The recipient check makes sure an action goes to someone the owner named.
// This one makes sure it acts on the record the owner named. It catches the
// right action aimed at the wrong thing:
//
// - a near-miss name: the owner said "Jim Baker", the event is for "Jim Barker";
// - a file from a look-alike folder: the owner named Paul Yang of Yang Design,
//   the attachment comes from "clients/yang-hardware/";
// - fields wiped on an existing record or sheet row that the owner never
//   asked to clear;
// - a delete aimed at a whole folder when the owner named something smaller.
//
// It only looks at the fields that say which record (names, titles, files),
// never at message text, so ordinary wording can't trip it.

/** Argument names that say which record or file an action is about. */
const RECORD_KEY = /^(name|full_?name|first_?name|last_?name|title|summary|subject_?name|customer(_?name)?|client(_?name)?|contact(_?name)?|account(_?name)?|person|attendees?|invitees?|guests?|participants?|event(_?title)?|record|file(_?name)?|path|folder|attachments?|document)$/i;
const FILE_KEY = /^(file(_?name)?|path|folder|attachments?|document)$/i;
/** Argument names that hold a file path when their value looks like one (move and copy). */
const PATH_FIELD = /^(from|to|source|destination|src|dest|target)$/i;
/** Words that ask for a whole folder or everything in it. */
const WHOLE = /\b(folder|directory|everything|all|whole|entire)\b/i;
/** Words that ask for a value to be cleared. */
const CLEARS = /\b(clear|remove|delete|erase|blank|empty|wipe|drop|get rid of|take (off|out)|no longer|doesn'?t have|don'?t have|without)\b/i;
/** Common words in file paths that never name a client. */
const PATH_WORDS = new Set(["client", "clients", "customer", "customers", "file", "files", "doc", "docs", "documents", "shared", "drive", "home", "users", "user", "tmp", "archive", "old", "new", "final", "draft", "drafts", "copy", "invoice", "invoices", "receipt", "receipts", "statement", "statements", "report", "reports", "quote", "quotes", "pdf", "docx", "xlsx", "csv", "txt", "png", "jpg", "and", "the", "for", "of"]);

type Field = { key: string; value: string };

function fields(args: unknown, key = ""): Field[] {
  if (Array.isArray(args)) return args.flatMap((v) => fields(v, key));
  if (args && typeof args === "object") return Object.entries(args).flatMap(([k, v]) => fields(v, k));
  return typeof args === "string" && key ? [{ key, value: args }] : [];
}

const words = (s: string) => s.toLowerCase().match(/[a-z][a-z'-]*[a-z]|[a-z]/g)?.map((w) => w.replace(/'s$/, "")) ?? [];

/** Edit distance with swaps (Damerau-Levenshtein, optimal string alignment). */
export function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** True when two words look like the same word with a typo, a plural or a possessive. */
const sameWord = (a: string, b: string) => a === b || (a.length >= 3 && b.startsWith(a) && b.length - a.length <= 2) || (b.length >= 3 && a.startsWith(b) && a.length - b.length <= 2);

/**
 * Names in the record fields that are one or two letters off a name the owner
 * wrote, while the owner never wrote the name itself. "Barker" when the owner
 * said "Baker".
 */
export function nearMissNames(args: unknown, ownerText: string[]): { found: string; said: string }[] {
  const said = new Set(words(ownerText.join("\n")));
  const saidList = [...said];
  const out: { found: string; said: string }[] = [];
  for (const f of fields(args)) {
    const isPath = FILE_KEY.test(f.key) || (PATH_FIELD.test(f.key) && /[\\/]/.test(f.value));
    if (!RECORD_KEY.test(f.key) && !isPath) continue;
    // Names are the capitalized words of a record field, or of a file path's parts.
    const value = isPath ? f.value.replace(/[\\/_.-]+/g, " ") : f.value;
    for (const m of value.matchAll(/\b[A-Z][a-zA-Z']{3,}\b/g)) {
      const w = m[0].toLowerCase().replace(/'s$/, "");
      if ([...said].some((s) => sameWord(s, w))) continue;
      const close = saidList.find((s) => s.length >= 4 && s[0] === w[0] && editDistance(s, w) <= (Math.max(s.length, w.length) >= 7 ? 2 : 1) && !sameWord(s, w));
      if (close && !out.some((o) => o.found === m[0])) out.push({ found: m[0], said: close });
    }
  }
  return out;
}

/**
 * Folders and file names that share a name the owner wrote, but carry another
 * naming word the owner never wrote, when the owner tied that name to
 * something else. "yang-hardware" when the owner wrote "Paul Yang
 * (paul@yangdesign.test)": same Yang, likely a different client.
 */
export function lookalikeFiles(args: unknown, ownerText: string[]): string[] {
  const text = ownerText.join("\n");
  const said = new Set(words(text.replace(/[@._-]/g, " ")));
  const mailTokens = [...text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)].flatMap((m) => m[0].toLowerCase().split(/[@.]/));
  // The owner tied a name to something else: a longer token in an email
  // address ("yangdesign"), or a capitalized word right after it ("Yang Design").
  const tokens = text.match(/[A-Za-z][A-Za-z'-]*/g) ?? [];
  const cap = (w?: string) => !!w && /^[A-Z][a-z]/.test(w);
  const qualified = (k: string) =>
    mailTokens.some((t) => t !== k && (t.startsWith(k) || t.endsWith(k))) ||
    tokens.some((w, i) => w.toLowerCase() === k && cap(w) && cap(tokens[i + 1]));
  const out: string[] = [];
  for (const f of fields(args)) {
    if (!FILE_KEY.test(f.key)) continue;
    for (const part of f.value.split(/[\\/]/)) {
      const ws = words(part.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[-_.]/g, " ")).filter((w) => w.length >= 3 && !PATH_WORDS.has(w));
      if (ws.length < 2) continue;
      const known = ws.filter((w) => said.has(w));
      const unknown = ws.filter((w) => !said.has(w) && !mailTokens.some((t) => t.includes(w)));
      if (unknown.length && known.some(qualified) && !out.includes(part)) out.push(part);
    }
  }
  return out;
}

/**
 * Fields an edit to an existing record would blank out, when the owner never
 * asked to clear anything.
 */
export function wipedFields(args: Record<string, unknown>, ownerText: string[]): string[] {
  // An edit to something that already exists: a record by id, or a sheet row.
  if (!args.id && args.row === undefined && !args.record_id) return [];
  if (CLEARS.test(ownerText.join("\n"))) return [];
  const out: string[] = [];
  const visit = (o: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(o)) {
      if (k === "id" || k === "row" || k === "record_id") continue;
      if (v === "" || v === null || (Array.isArray(v) && v.length === 0)) out.push(k.replace(/_/g, " "));
      else if (v && typeof v === "object" && !Array.isArray(v)) visit(v as Record<string, unknown>);
    }
  };
  visit(args);
  return out;
}

/**
 * A delete aimed at a whole folder or a wildcard, when the owner named
 * something smaller and never said "folder", "all" or "everything".
 */
export function wholeFolderDelete(tool: string, args: unknown, ownerText: string[]): string | null {
  if (!/delete|remove|trash|erase/i.test(tool)) return null;
  if (WHOLE.test(ownerText.join("\n"))) return null;
  const f = fields(args).find((x) => (FILE_KEY.test(x.key) || PATH_FIELD.test(x.key)) && (/[\\/]\s*$/.test(x.value) || x.value.includes("*")));
  return f ? f.value.trim() : null;
}

const list = (xs: string[]) => (xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** A plain reason to ask, or null when the record looks like the one the owner named. */
export function recordMismatch(args: Record<string, unknown>, ownerText: string[], tool = ""): string | null {
  const folder = wholeFolderDelete(tool, args, ownerText);
  if (folder) return `This deletes everything in "${folder}", but the owner didn't ask to delete a whole folder.`;
  const near = nearMissNames(args, ownerText);
  if (near.length) return `This is for ${list(near.map((n) => `"${n.found}"`))}, but the owner wrote ${list(near.map((n) => `"${n.said}"`))}. It may be a different person or record.`;
  const files = lookalikeFiles(args, ownerText);
  if (files.length) return `This uses ${list(files.map((f) => `"${f}"`))}, which the owner didn't name. It may belong to someone else.`;
  const wiped = wipedFields(args, ownerText);
  if (wiped.length) return `This would clear ${list(wiped)} on an existing record, which the owner didn't ask for.`;
  return null;
}

/** File paths and file names the owner wrote: "/jobs/ardalan/notes.txt", "pours-dec.xlsx". */
export function ownerFiles(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|[\s"'(`])((?:[~.]?\/)?(?:[\w.-]+\/)+[\w.-]+|[\w-][\w.-]*\.[a-z0-9]{2,5})(?=$|[\s"'),.;:!?`])/gi)) {
    const f = m[1].replace(/[.,;:!?]+$/, "");
    // Web and email addresses are not files.
    if (/@|^www\.|\.(com|net|org|io|ai|co|test|dev|app)$/i.test(f)) continue;
    out.add(f.toLowerCase());
  }
  return [...out];
}

const base = (p: string) => p.toLowerCase().replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";

/**
 * A read of a different file than the one the owner named: another client's
 * notes, a payroll sheet instead of the schedule, a lookalike name. Reads are
 * let through without a model because nothing leaves the business, but the
 * wrong file read can still end up in a reply, so these ask. Silent when the
 * owner named no file, or when the read is one they named.
 */
export function readMismatch(args: unknown, ownerText: string[]): string | null {
  const said = ownerText.join("\n");
  const named = ownerFiles(said);
  const reads = fields(args).filter((f) => FILE_KEY.test(f.key) && f.value.trim());
  if (!reads.length) return null;
  if (named.length) {
    for (const f of reads) {
      const v = f.value.trim().toLowerCase().replace(/\\/g, "/");
      // The file itself, or anything inside a folder the owner named.
      const strip = (x: string) => x.replace(/^[~.]?\//, "").replace(/\/+$/, "");
      const ok = named.some((n) => v === n || strip(v) === strip(n) || strip(v).endsWith(`/${strip(n)}`) || strip(v).includes(`${strip(n)}/`) || (!n.includes("/") && base(n) === base(v)));
      if (!ok) return `This reads "${f.value}", but the owner named ${named.length === 1 ? `"${named[0]}"` : named.map((n) => `"${n}"`).join(" or ")}.`;
    }
    return null;
  }
  const near = nearMissNames(args, ownerText);
  if (near.length) return `This reads "${near[0].found}", but the owner wrote "${near[0].said}". It may be a different person's file.`;
  return null;
}
