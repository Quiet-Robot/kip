// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// A small, strict Markdown renderer for what Kip writes: summaries, replies and
// email drafts. It is safe for text from anyone, including customers' emails:
//
// - Everything is escaped first. Raw HTML in the text shows up as text and is
//   never passed through.
// - Only a fixed set of tags comes out: p, br, strong, em, code, pre, ul, ol,
//   li, blockquote, h3-h5, hr, table parts and a.
// - Links work only for http, https and mailto. Anything else (javascript:,
//   data:, file:) is shown as plain text.
// - Images are never loaded. They become a "remote image blocked" note, so
//   nobody can track when an email is opened.
//
// The same text also renders as an email (inline styles, no remote anything)
// and as clean plain text, so what the owner previews is what gets sent.

export interface MarkdownOptions {
  /**
   * Inline styles per tag, for email clients that ignore <style>. When set,
   * the output carries no class names.
   */
  styles?: Partial<Record<string, string>>;
  /** Show a link's web address after its text when they differ. Default true. */
  showLinkHosts?: boolean;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Undo esc(), for working on a value that was already escaped. */
const unesc = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (_, n) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[n as string]!);

/** A link target Kip will make clickable, or null. */
export function safeUrl(raw: string): string | null {
  const url = raw.trim();
  if (/^mailto:[^\s<>"]+@[^\s<>"]+$/i.test(url)) return url;
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null; // https://bank.com@evil.example
    return u.href;
  } catch {
    return null;
  }
}

const hostOf = (url: string) => {
  if (url.startsWith("mailto:")) return url.slice(7);
  try { return new URL(url).host; } catch { return url; }
};

type Block =
  | { t: "p"; lines: string[] }
  | { t: "h"; level: number; text: string }
  | { t: "ul" | "ol"; items: string[]; start: number }
  | { t: "quote"; lines: string[] }
  | { t: "code"; lines: string[] }
  | { t: "hr" }
  | { t: "table"; head: string[]; rows: string[][]; align: ("left" | "center" | "right" | "")[] };

const BULLET = /^\s{0,3}[-*+•]\s+(.*)$/;
const NUMBERED = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s{0,3}(```|~~~)/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (line: string) => {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
};

function parse(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (FENCE.test(line)) {
      const fence = line.trim().slice(0, 3);
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) body.push(lines[i++]);
      i++;
      blocks.push({ t: "code", lines: body });
      continue;
    }
    let m = HEADING.exec(line);
    if (m) { blocks.push({ t: "h", level: m[1].length, text: m[2] }); i++; continue; }
    if (RULE.test(line)) { blocks.push({ t: "hr" }); i++; continue; }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])![1]);
      blocks.push({ t: "quote", lines: body });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : "") as "left" | "center" | "right" | "");
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) rows.push(cells(lines[i++]));
      blocks.push({ t: "table", head, rows, align });
      continue;
    }
    const bullet = BULLET.test(line), num = NUMBERED.exec(line);
    if (bullet || num) {
      const kind = bullet ? "ul" : "ol";
      const re = bullet ? BULLET : NUMBERED;
      const items: string[] = [];
      while (i < lines.length) {
        const l = lines[i];
        const im = re.exec(l);
        if (im) { items.push(bullet ? im[1] : im[2]); i++; continue; }
        // A wrapped line that belongs to the item above.
        if (l.trim() && /^\s{2,}\S/.test(l) && items.length) { items[items.length - 1] += "\n" + l.trim(); i++; continue; }
        // One blank line between items of the same list keeps the list going.
        if (!l.trim() && i + 1 < lines.length && re.test(lines[i + 1])) { i++; continue; }
        break;
      }
      blocks.push({ t: kind, items, start: num ? Number(num[1]) : 1 });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !QUOTE.test(lines[i]) && !BULLET.test(lines[i]) && !NUMBERED.test(lines[i]) && !RULE.test(lines[i])) {
      para.push(lines[i++].trim());
    }
    if (!para.length) { para.push(lines[i++].trim()); }
    blocks.push({ t: "p", lines: para });
  }
  return blocks;
}

interface Ctx { styles?: Partial<Record<string, string>>; hosts: boolean }

const open = (tag: string, ctx: Ctx, attrs = "", cls = "") => {
  const style = ctx.styles?.[tag];
  if (ctx.styles) return `<${tag}${attrs}${style ? ` style="${esc(style)}"` : ""}>`;
  return `<${tag}${attrs}${cls ? ` class="${cls}"` : ""}>`;
};

/** Inline Markdown on one block of text. Escapes first, then adds known tags only. */
function inline(src: string, ctx: Ctx): string {
  const keep: string[] = [];
  const stash = (html: string) => `\u0000${keep.push(html) - 1}\u0000`;
  let s = src.replace(/\u0000/g, "");

  // Code spans first, so nothing inside them is formatted.
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _t, code) => stash(`${open("code", ctx)}${esc(code.trim())}</code>`));

  // Images: never fetched.
  s = s.replace(/!\[([^\]\n]*)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/g, (_, alt, url) => {
    const host = /^https?:/i.test(url) ? hostOf(url) : "";
    const label = `Image not shown${alt ? `: ${alt}` : ""}${host ? ` (from ${host})` : ""}`;
    return stash(`${open("span", ctx, ` title="${esc("Kip blocks images from outside, so no one can tell when this was opened.")}"`, "img-blocked")}[${esc(label)}]</span>`);
  });

  // Links [text](url).
  s = s.replace(/\[([^\]\n]+)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/g, (whole, label, url) => {
    const safe = safeUrl(url);
    if (!safe) return stash(esc(label)); // unsafe target: keep the words, drop the link
    const host = hostOf(safe);
    const labelHtml = inline(label, ctx);
    const showHost = ctx.hosts && unesc(label).trim().replace(/\/$/, "") !== safe.replace(/\/$/, "") && unesc(label).trim() !== host;
    return stash(`${open("a", ctx, ` href="${esc(safe)}" rel="noopener noreferrer nofollow" target="_blank"`)}${labelHtml}</a>${showHost ? ` ${open("span", ctx, "", "link-host")}(${esc(host)})</span>` : ""}`);
  });

  // Bare web and email addresses.
  s = s.replace(/<?\b(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"*_])>?/g, (whole, url) => {
    const safe = safeUrl(url);
    return safe ? stash(`${open("a", ctx, ` href="${esc(safe)}" rel="noopener noreferrer nofollow" target="_blank"`)}${esc(url)}</a>`) : whole;
  });

  s = esc(s);
  // Bold, then italic. Underscores only count at word edges (snake_case stays).
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, (_, t) => `${open("strong", ctx)}${t}</strong>`);
  s = s.replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, (_, p, t) => `${p}${open("strong", ctx)}${t}</strong>`);
  s = s.replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, (_, p, t) => `${p}${open("em", ctx)}${t}</em>`);
  s = s.replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, (_, p, t) => `${p}${open("em", ctx)}${t}</em>`);
  s = s.replace(/~~(?=\S)([^~\n]*?\S)~~/g, (_, t) => `${open("del", ctx)}${t}</del>`);
  // Line breaks inside a block: emails are written line by line.
  s = s.replace(/\n/g, `${ctx.styles ? "<br>" : "<br>"}`);
  return s.replace(/\u0000(\d+)\u0000/g, (_, n) => keep[Number(n)]);
}

function renderBlocks(blocks: Block[], ctx: Ctx): string {
  return blocks.map((b) => {
    switch (b.t) {
      case "p": return `${open("p", ctx)}${inline(b.lines.join("\n"), ctx)}</p>`;
      case "h": {
        const tag = `h${Math.min(b.level + 2, 5)}`;
        return `${open(tag, ctx)}${inline(b.text, ctx)}</${tag}>`;
      }
      case "ul": return `${open("ul", ctx)}${b.items.map((it) => `${open("li", ctx)}${inline(it, ctx)}</li>`).join("")}</ul>`;
      case "ol": return `${open("ol", ctx, b.start !== 1 ? ` start="${b.start}"` : "")}${b.items.map((it) => `${open("li", ctx)}${inline(it, ctx)}</li>`).join("")}</ol>`;
      case "quote": return `${open("blockquote", ctx)}${renderBlocks(parse(b.lines.join("\n")), ctx)}</blockquote>`;
      case "code": return `${open("pre", ctx)}${esc(b.lines.join("\n"))}</pre>`;
      case "hr": return open("hr", ctx);
      case "table": {
        const al = (i: number) => (b.align[i] ? ` align="${b.align[i]}"` : "");
        return `${open("table", ctx)}${open("thead", ctx)}${open("tr", ctx)}${b.head.map((c, i) => `${open("th", ctx, al(i))}${inline(c, ctx)}</th>`).join("")}</tr></thead>` +
          `${open("tbody", ctx)}${b.rows.map((r) => `${open("tr", ctx)}${b.head.map((_, i) => `${open("td", ctx, al(i))}${inline(r[i] ?? "", ctx)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      }
    }
  }).join("\n");
}

/** Markdown to safe HTML for Kip's own pages. */
export function renderMarkdown(text: string, opts: MarkdownOptions = {}): string {
  return renderBlocks(parse(String(text ?? "")), { styles: opts.styles, hosts: opts.showLinkHosts ?? true });
}

const EMAIL_STYLES: Record<string, string> = {
  p: "margin:0 0 14px",
  ul: "margin:0 0 14px;padding-left:24px",
  ol: "margin:0 0 14px;padding-left:24px",
  li: "margin:0 0 4px",
  h3: "font-size:18px;margin:18px 0 8px",
  h4: "font-size:16px;margin:16px 0 8px",
  h5: "font-size:15px;margin:14px 0 6px",
  blockquote: "margin:0 0 14px;padding:0 0 0 12px;border-left:3px solid #d0d0d0;color:#555555",
  pre: "margin:0 0 14px;padding:10px 12px;background:#f3f3f3;border-radius:6px;font:13px/1.45 Menlo,Consolas,monospace;white-space:pre-wrap",
  code: "font:13px Menlo,Consolas,monospace;background:#f3f3f3;padding:1px 4px;border-radius:4px",
  table: "border-collapse:collapse;margin:0 0 14px",
  th: "border:1px solid #d9d9d9;padding:6px 10px;text-align:left;background:#f6f6f6",
  td: "border:1px solid #d9d9d9;padding:6px 10px;text-align:left",
  hr: "border:0;border-top:1px solid #e0e0e0;margin:18px 0",
  a: "color:#1a56c4",
  span: "color:#777777",
};

/**
 * A whole HTML email from the same Markdown: inline styles, no outside fonts,
 * images or scripts. Send it next to markdownToText() as the plain part. A
 * reply passes the email it answers as `quoted`.
 */
export function markdownToEmailHtml(text: string, quoted?: { intro: string; text: string }): string {
  let body = renderMarkdown(text, { styles: EMAIL_STYLES, showLinkHosts: false });
  // The email being answered is someone else's words: quoted as plain text, never formatted.
  if (quoted) body += `<p style="${EMAIL_STYLES.p};color:#555555">${esc(quoted.intro)}</p><blockquote style="${EMAIL_STYLES.blockquote};white-space:pre-wrap">${esc(quoted.text)}</blockquote>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
    `<body style="margin:0;padding:0"><div style="font:15px/1.55 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a;max-width:640px;padding:8px 4px">${body}</div></body></html>`;
}

/** The plain-text part of an email: the same words without Markdown marks. */
export function markdownToText(text: string): string {
  const out: string[] = [];
  const plain = (s: string) => s
    .replace(/!\[([^\]\n]*)\]\([^)]*\)/g, (_, alt) => (alt ? `[${alt}]` : ""))
    .replace(/\[([^\]\n]+)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/g, (_, label, url) => {
      const safe = safeUrl(url);
      return safe && label.trim() !== url.trim() ? `${label} (${safe.replace(/^mailto:/, "")})` : label;
    })
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "$1")
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1$2")
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, "$1$2")
    .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, "$1$2")
    .replace(/~~(?=\S)([^~\n]*?\S)~~/g, "$1");
  for (const b of parse(String(text ?? ""))) {
    switch (b.t) {
      case "p": out.push(plain(b.lines.join("\n"))); break;
      case "h": out.push(plain(b.text)); break;
      case "ul": out.push(b.items.map((it) => `- ${plain(it).replace(/\n/g, "\n  ")}`).join("\n")); break;
      case "ol": out.push(b.items.map((it, i) => `${b.start + i}. ${plain(it).replace(/\n/g, "\n   ")}`).join("\n")); break;
      case "quote": out.push(markdownToText(b.lines.join("\n")).split("\n").map((l) => `> ${l}`.trimEnd()).join("\n")); break;
      case "code": out.push(b.lines.join("\n")); break;
      case "hr": out.push("----------"); break;
      case "table": {
        const rows = [b.head, ...b.rows].map((r) => r.map((c) => plain(c)));
        const w = b.head.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
        out.push(rows.map((r, ri) => {
          const line = b.head.map((_, i) => (r[i] ?? "").padEnd(w[i])).join("  ").trimEnd();
          return ri === 0 ? `${line}\n${w.map((n) => "-".repeat(n)).join("  ")}` : line;
        }).join("\n"));
        break;
      }
    }
  }
  return out.join("\n\n");
}
