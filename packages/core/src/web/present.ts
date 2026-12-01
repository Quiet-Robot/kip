// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// How actions and emails look to the owner: plain business words instead of
// tool names, file names, row numbers and JSON. Emails are shown the way the
// person getting them will see them.
//
// Everything here is shown to the owner but written by the AI or by outsiders
// (customers' emails, documents), so every value is escaped, and formatted
// text goes through the strict renderer in kip-integrations/markdown, which
// never passes raw HTML through and never loads remote images.
import { renderMarkdown } from "@quietrobot/kip-integrations/markdown";
import { html, raw, type Html } from "./html.ts";

/** Kip's formatted text (summaries, replies, email bodies) as safe HTML. */
export const md = (text: string | null | undefined) => raw(`<div class="md">${renderMarkdown(text ?? "")}</div>`);

export interface EmailView {
  from?: string;
  to: string;
  cc?: string;
  subject: string;
  body: string;
  date?: string;
  attachments?: string[];
  /** Shown instead of the subject when there is none (e.g. a reply). */
  subjectNote?: string;
}

/** An email the way the person getting it will see it. */
export function emailPreview(e: EmailView, extra?: Html): Html {
  return html`<div class="email" role="group" aria-label="Email preview">
    <dl class="email-head">
      ${e.from ? html`<div><dt>From</dt><dd>${e.from}</dd></div>` : ""}
      ${e.to ? html`<div><dt>To</dt><dd>${e.to}</dd></div>` : ""}
      ${e.cc ? html`<div><dt>Cc</dt><dd>${e.cc}</dd></div>` : ""}
      <div><dt>Subject</dt><dd class="email-subject">${e.subject || html`<span class="muted">${e.subjectNote ?? "(no subject)"}</span>`}</dd></div>
      ${e.date ? html`<div><dt>Date</dt><dd>${e.date}</dd></div>` : ""}
    </dl>
    <div class="email-body">${md(e.body)}</div>
    ${e.attachments?.length ? html`<div class="email-files">${e.attachments.map((f) => html`<span class="file">📎 ${f.split("/").pop()}</span>`)}</div>` : ""}
    ${extra ?? ""}
  </div>`;
}

// ---------- actions ----------

export interface ActionView {
  /** Small line above the question, e.g. "Email" or "Calendar". */
  kind: string;
  /** The yes/no question for the owner. */
  question: string;
  yes: string;
  no: string;
  /** An email to preview, for anything that sends one. */
  email?: EmailView;
  /** The details, in plain words. */
  details: [string, Html | string][];
  /** Where the change happens, in small print (file and row, for example). */
  where?: string;
  /** For a change to something that already exists: each value as it is now and as it will be. */
  changes?: { label: string; now: string; empty: boolean; after: Html | string }[];
  /** What the changed thing is, in a few words (e.g. "Wednesday · 1:00-3:00 · Jo"). */
  context?: string;
}

/** A spreadsheet cell that only marks an empty slot: "", "(open)", "free", "TBD"... */
const EMPTY_CELL = /^\s*[([]?\s*(open|empty|free|available|tbd|none|-+)?\s*[)\]]?\s*$/i;

/**
 * One spreadsheet row as the spreadsheets plugin describes it
 * ("Row 6: day: Wednesday | time: 1:00-3:00 | customer: (open)"), as
 * column -> value. Null when the text isn't a row.
 */
export function parseRowText(text: string, row: number): Record<string, string> | null {
  const line = text.split("\n").find((l) => l.startsWith(`Row ${row}: `));
  if (!line) return null;
  const body = line.slice(`Row ${row}: `.length);
  const out: Record<string, string> = {};
  if (body === "(empty)") return out;
  for (const part of body.split(" | ")) {
    const i = part.indexOf(": ");
    if (i <= 0) return null;
    out[part.slice(0, i)] = part.slice(i + 2);
  }
  return out;
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
/** "customer_name" -> "Customer name" */
export const humanize = (k: string) => {
  const s = k.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
/** "schedule-this-week.csv" -> "Schedule this week" */
export const fileTitle = (f: string) => humanize(f.split(/[\\/]/).pop()!.replace(/\.[a-z0-9]{1,5}$/i, ""));

const DATE_TIME = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
/** "2026-12-05T08:00" -> "Saturday, December 5 at 8:00 AM". Times without a zone are shown as written. */
export function friendlyWhen(v: string): string {
  if (!DATE_TIME.test(v.trim())) return v;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(v.trim())!;
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(v.trim());
  const d = hasZone ? new Date(v) : new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)));
  if (Number.isNaN(d.getTime())) return v;
  const tz = hasZone ? undefined : "UTC";
  const day = d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: tz });
  if (!m[4]) return day;
  return `${day} at ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz })}`;
}

const HIDDEN = /(^|_)(id|ids|uid|token|draft_id|allow_overlap|sheet)$/i;

/** One value, in plain words. */
function valueOf(v: unknown, key = ""): Html | string {
  if (v == null || v === "") return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return /price|amount|total|cost|discount/i.test(key) ? `$${v.toLocaleString("en-US", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}` : v.toLocaleString("en-US");
  if (typeof v === "string") return v.includes("\n") ? html`<span class="pre">${v}</span>` : friendlyWhen(v);
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x !== "object" || x == null)) return v.map((x) => str(x)).join(", ");
    return html`<ul class="plain">${v.map((x) => html`<li>${valueOf(x)}</li>`)}</ul>`;
  }
  if (typeof v === "object") {
    const rows = Object.entries(v as Record<string, unknown>).filter(([k, x]) => !HIDDEN.test(k) && x !== "" && x != null);
    return html`<span class="kv">${rows.map(([k, x]) => html`<span><b>${humanize(k)}:</b> ${valueOf(x, k)}</span>`)}</span>`;
  }
  return str(v);
}

/** The details of an action, minus what the question already says. */
export function detailsOf(args: Record<string, unknown>, skip: string[] = []): [string, Html | string][] {
  const out: [string, Html | string][] = [];
  for (const [k, v] of Object.entries(args)) {
    if (skip.includes(k) || HIDDEN.test(k) || v === "" || v == null) continue;
    // A record of column -> value reads best as its own lines.
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) if (cv !== "" && cv != null) out.push([ck.trim() ? ck.charAt(0).toUpperCase() + ck.slice(1) : ck, valueOf(cv, ck)]);
      continue;
    }
    out.push([humanize(k), valueOf(v, k)]);
  }
  return out;
}

const firstValue = (v: unknown) => {
  if (!v || typeof v !== "object") return "";
  const vals = Object.values(v as Record<string, unknown>).filter((x) => typeof x === "string" && x.trim()) as string[];
  return vals[0] ?? "";
};
const minutes = (n: unknown) => {
  const m = Number(n);
  if (!m) return "";
  return m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} minutes`;
};

/**
 * Turns a held action into a plain question with fitting buttons. Integration
 * tools are named "<integration>__<action>", so the part after "__" is what is
 * matched. Anything not listed falls back to the action's own summary.
 */
export function presentAction(tool: string, args: Record<string, unknown>, summary: string, opts: { from?: string; before?: Record<string, string> } = {}): ActionView {
  const action = tool.includes("__") ? tool.slice(tool.lastIndexOf("__") + 2) : tool;
  const a = args;
  const asList = (v: unknown) => (Array.isArray(v) ? v.map(str) : str(v) ? [str(v)] : []);
  switch (action) {
    case "send_email":
      return { kind: "Email", question: `Send this email to ${str(a.to)}?`, yes: "Send it", no: "Don't send",
        email: { from: opts.from, to: str(a.to), cc: str(a.cc), subject: str(a.subject), body: str(a.body), attachments: asList(a.attachments) }, details: [] };
    case "reply":
      return { kind: "Email reply", question: `Send this reply to ${str(a.to)}?`, yes: "Send reply", no: "Don't send",
        email: { from: opts.from, to: str(a.to), subject: "", subjectNote: "Re: the email they sent", body: str(a.body), attachments: asList(a.attachments) }, details: [] };
    case "draft_email":
      return { kind: "Email draft", question: `Save this draft to ${str(a.to)} in the Outbox?`, yes: "Save draft", no: "Don't save",
        email: { from: opts.from, to: str(a.to), subject: str(a.subject), body: str(a.body) }, details: [] };
    case "update_row": {
      const who = firstValue(a.values);
      const title = fileTitle(str(a.file));
      const values = (a.values && typeof a.values === "object" ? a.values : {}) as Record<string, unknown>;
      const where = `Row ${str(a.row)} of ${str(a.file)}${a.sheet ? `, sheet ${str(a.sheet)}` : ""}. Nothing else in the file changes.`;
      const before = opts.before;
      if (!before) {
        // Kip couldn't read the row, so say plainly that these are only the new values.
        return { kind: "Spreadsheet", question: `Change row ${str(a.row)} of ${title}${who ? ` to ${who}` : ""}?`, yes: "Make the change", no: "Don't change it",
          details: detailsOf(a, ["file", "row"]), where: `${where} Kip couldn't show what's in the row now, so check it before you say yes.` };
      }
      const lc = (k: string) => k.trim().toLowerCase();
      const nowOf = (k: string) => Object.entries(before).find(([bk]) => lc(bk) === lc(k))?.[1] ?? "";
      const changes = Object.entries(values).map(([k, v]) => {
        const now = nowOf(k);
        const empty = EMPTY_CELL.test(now);
        return { label: k.charAt(0).toUpperCase() + k.slice(1), now: empty ? (now.trim() ? "open" : "empty") : now, empty, after: valueOf(v, k) };
      });
      const changed = new Set(Object.keys(values).map(lc));
      const context = Object.entries(before).filter(([k, v]) => !changed.has(lc(k)) && !EMPTY_CELL.test(v)).map(([, v]) => v).slice(0, 4).join(" · ");
      const open = changes.every((c) => c.empty);
      const overwrites = changes.filter((c) => !c.empty && c.now !== str(c.after)).length;
      const slot = context ? ` (${context})` : "";
      const question = open
        ? `Put ${who || "this"} in the open slot${slot} on ${title}?`
        : `Change the ${context ? `${context} line` : `line in row ${str(a.row)}`} on ${title}?`;
      return { kind: "Spreadsheet", question, yes: open ? "Fill the slot" : "Make the change", no: "Don't change it",
        details: [], changes, context,
        where: overwrites ? `${where} ${overwrites === 1 ? "One value" : `${overwrites} values`} already there will be replaced.` : where };
    }
    case "add_row": {
      const who = firstValue(a.values);
      return { kind: "Spreadsheet", question: who ? `Add ${who} to ${fileTitle(str(a.file))}?` : `Add a line to ${fileTitle(str(a.file))}?`, yes: "Add it", no: "Don't add",
        details: detailsOf(a, ["file"]), where: `New line at the bottom of ${str(a.file)}` };
    }
    case "create_spreadsheet":
      return { kind: "Spreadsheet", question: `Make a new spreadsheet called ${fileTitle(str(a.file))}?`, yes: "Make it", no: "Don't make it", details: detailsOf(a, ["file"]), where: str(a.file) };
    case "book_appointment":
      return { kind: "Calendar", question: `Book “${str(a.title)}” for ${friendlyWhen(str(a.start))}?`, yes: "Book it", no: "Don't book",
        details: [["How long", minutes(a.minutes)], ...detailsOf(a, ["title", "start", "minutes"])].filter(([, v]) => v) as [string, Html | string][] };
    case "move_appointment":
      return { kind: "Calendar", question: `Move “${str(a.title)}” to ${friendlyWhen(str(a.new_start))}?`, yes: "Move it", no: "Keep the old time",
        details: [["New length", minutes(a.minutes)]].filter(([, v]) => v) as [string, string][] };
    case "cancel_appointment":
      return { kind: "Calendar", question: `Cancel “${str(a.title)}”?`, yes: "Cancel it", no: "Keep it", details: [] };
    case "mark_invoice_paid":
      return { kind: "Invoices", question: `Mark invoice ${str(a.number)} as paid?`, yes: "Mark it paid", no: "Not yet", details: detailsOf(a, ["number"]) };
    case "cancel_invoice":
      return { kind: "Invoices", question: `Cancel invoice ${str(a.number)}?`, yes: "Cancel it", no: "Keep it", details: [] };
    case "make_invoice":
      return { kind: "Invoices", question: `Make an invoice for ${str(a.customer_name)}?`, yes: "Make it", no: "Don't make it", details: detailsOf(a, ["customer_name"]) };
    case "save_contact":
      return { kind: "Contacts", question: a.id ? `Update ${str(a.name)}'s contact details?` : `Save ${str(a.name)} as a new contact?`, yes: a.id ? "Update" : "Save contact", no: "Don't save", details: detailsOf(a, ["name"]) };
    case "mark_email":
      return { kind: "Email", question: `Mark that email as ${str(a.as)}?`, yes: "Yes", no: "No", details: [] };
    case "move_email":
      return { kind: "Email", question: `Move that email to ${str(a.to_folder)}?`, yes: "Move it", no: "Leave it", details: [] };
    case "fill_form":
    case "create_document":
      return { kind: "Documents", question: `${summary}?`, yes: "Go ahead", no: "Don't", details: detailsOf(a, ["file"]), where: str(a.file) };
    case "run_code":
      return { kind: "Calculation", question: "Run this calculation in a sandbox?", yes: "Run it", no: "Don't run", details: [["Program", html`<pre>${str(a.code)}</pre>`]] };
    default:
      return { kind: "Action", question: `${summary.replace(/[.?]$/, "")}?`, yes: "Yes, do it", no: "No", details: detailsOf(a) };
  }
}

/** The fields a person can change before approving, with plain labels. Keys are what the form sends back. */
export function editableFields(args: Record<string, unknown>): { key: string; label: string; value: string; long: boolean }[] {
  const out: { key: string; label: string; value: string; long: boolean }[] = [];
  for (const [k, v] of Object.entries(args)) {
    if (HIDDEN.test(k) || k === "file") continue;
    if (typeof v === "string") out.push({ key: k, label: humanize(k), value: v, long: v.includes("\n") || v.length > 80 || k === "body" });
    else if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) {
        if (typeof cv === "string") out.push({ key: `${k}.${ck}`, label: ck.charAt(0).toUpperCase() + ck.slice(1), value: cv, long: cv.includes("\n") || cv.length > 80 });
      }
    }
  }
  return out;
}
