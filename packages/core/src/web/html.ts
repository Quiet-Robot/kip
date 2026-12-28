// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Tiny HTML helpers. Server-rendered pages, no build step, no outside requests
// (no web fonts or CDNs), so Kip works the same on an office box with no internet.

import { createHash } from "node:crypto";

export const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export class Html {
  constructor(public s: string) {}
  toString() { return this.s; }
}
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Html {
  let out = "";
  strings.forEach((str, i) => {
    out += str;
    if (i < vals.length) {
      const v = vals[i];
      if (v instanceof Html) out += v.s;
      else if (Array.isArray(v)) out += v.map((x) => (x instanceof Html ? x.s : esc(x))).join("");
      else if (v === false || v == null) out += "";
      else out += esc(v);
    }
  });
  return new Html(out);
}
export const raw = (s: string) => new Html(s);

// Formatted text, email previews and approval cards.
const MARKDOWN_CSS = `
.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}
.md p{margin:0 0 12px}.md ul,.md ol{margin:0 0 12px;padding-left:24px}.md li{margin:0 0 4px}
.md h3,.md h4,.md h5{margin:16px 0 8px;font-size:17px}.md h4,.md h5{font-size:15px}
.md blockquote{margin:0 0 12px;padding:0 0 0 12px;border-left:3px solid var(--line);color:var(--muted)}
.md code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;background:var(--stone);padding:1px 5px;border-radius:5px}
.md table{width:auto;margin:0 0 12px}.md th,.md td{border:1px solid var(--line);padding:6px 10px}
.md hr{border:0;border-top:1px solid var(--line);margin:16px 0}
.md a{color:var(--link)}.md .link-host{color:var(--muted);font-size:13px}
.md .img-blocked{display:inline-block;font-size:13px;color:var(--muted);border:1px dashed var(--line);border-radius:6px;padding:1px 8px}
.email{border:1px solid var(--line);border-radius:12px;background:var(--paper);overflow:hidden;margin:12px 0}
.email-head{margin:0;padding:10px 16px;border-bottom:1px solid var(--line);font-size:14px}
.email-head>div{display:flex;gap:10px;padding:2px 0}.email-head dt{width:64px;flex:none;color:var(--muted)}.email-head dd{margin:0;min-width:0;overflow-wrap:anywhere}
.email-subject{font-weight:600}
.email-body{padding:16px;font-size:15px;line-height:1.55;overflow-wrap:anywhere}
.email-files{padding:0 16px 14px;display:flex;gap:8px;flex-wrap:wrap}.email-files .file{font-size:13px;border:1px solid var(--line);border-radius:8px;padding:3px 9px;background:var(--card)}
.ask-kind{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--signal-text)}
.ask-q{font-size:21px;line-height:1.3;letter-spacing:-.01em;margin:4px 0 8px}
.ask-why{margin:0 0 12px}.ask-why b{font-weight:600}
table.changes{margin:0 0 12px;font-size:15px}table.changes th[scope=row]{color:var(--muted);font-weight:400;width:1%;white-space:nowrap;padding-right:16px}
table.changes td{overflow-wrap:break-word}table.changes thead th{font-size:13px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
dl.facts{margin:0 0 12px;display:grid;grid-template-columns:minmax(90px,max-content) 1fr;gap:6px 16px;font-size:15px}
dl.facts dt{color:var(--muted)}dl.facts dd{margin:0;overflow-wrap:anywhere}
.pre{white-space:pre-wrap}.kv{display:flex;flex-direction:column}ul.plain{margin:0;padding-left:18px}
.ask-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px}
.ask-actions .btn{padding:10px 18px}
.ask-actions input{flex:1;min-width:180px}
.ask-for{margin-top:12px}
.exchange{display:grid;gap:14px 16px;margin:12px 0}
@media (min-width:820px){.exchange{grid-template-columns:1fr 1fr}}
.exchange .email{margin:6px 0 0}
.exchange .theirs .email{background:var(--stone)}
.label{font-size:13px;font-weight:600;color:var(--ink)}.label .muted{font-weight:400}
.sources{margin:12px 0;padding:12px 16px;border:1px solid var(--line);border-radius:12px;background:var(--paper)}
.sources ul{list-style:none;margin:8px 0 0;padding:0}.sources li{padding:6px 0;border-top:1px solid var(--line);font-size:14px;display:grid;grid-template-columns:80px 1fr;gap:10px;overflow-wrap:anywhere}
.sources li:first-child{border-top:0}.sources .amt{font-variant-numeric:tabular-nums}
.sources li.unsure{color:var(--bad)}.pill.check{color:var(--bad);margin-left:4px}
.sources mark{background:color-mix(in srgb,var(--signal) 45%,transparent);color:inherit;border-radius:3px;padding:0 2px}
`;

const CSS = `
/* Kip's colors (Quiet Robot family): Butter is a fill with Ink on it, never
   text on Paper. Butter Text (#7A5C00) is the readable gold on light pages;
   on dark pages Butter itself reads. The antenna dot is the family's green. */
:root{--paper:#EFEDE7;--card:#fbfaf7;--ink:#141517;--muted:#5E636B;--line:#DEDCD5;--stone:#E2DFD8;--signal:#F4CF5D;--signal-hover:#EBC13C;--on-signal:#141517;--signal-text:#7A5C00;--signal-edge:#9A7600;--ok:#17663f;--warn:#8a4f00;--bad:#b3261e;--link:#1a56c4;--focus:#141517}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--paper:#141517;--card:#1c1e21;--ink:#EFEDE7;--muted:#a3a8b0;--line:#3a3d44;--stone:#26282c;--signal-hover:#F8DC86;--signal-text:#F4CF5D;--signal-edge:#F4CF5D;--ok:#5fd49a;--warn:#f0b35a;--bad:#ff8a80;--link:#8ab4ff;--focus:#F4CF5D}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:inherit}
header.top{display:flex;align-items:center;gap:20px;padding:14px 20px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:-.02em;font-size:20px;text-decoration:none}
.brand svg{width:30px;height:30px;flex:none}
nav{display:flex;gap:4px;flex-wrap:wrap}
nav a{padding:6px 10px;border-radius:8px;text-decoration:none;color:var(--muted)}
nav a[aria-current],nav a:hover{background:var(--stone);color:var(--ink)}
nav .count{background:var(--signal);color:var(--on-signal);border-radius:99px;padding:0 7px;font-size:12px;font-weight:700;margin-left:4px}
main{max-width:980px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:28px;letter-spacing:-.02em;margin:8px 0 4px}
h2{font-size:18px;margin:28px 0 10px}
p.lead{color:var(--muted);margin:0 0 20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin:10px 0}
.card>h2:first-child{margin-top:2px}
.card.ask{border-left:5px solid var(--signal-edge)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.job{display:block;text-decoration:none;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
.job:hover{border-color:var(--ink)}
.job b{display:block;margin-bottom:4px}
.job span{color:var(--muted);font-size:14px}
.muted{color:var(--muted)}
.small{font-size:13px}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
.pill{display:inline-block;padding:1px 9px;border-radius:99px;font-size:12px;border:1px solid var(--line);background:var(--stone)}
.pill.running{color:var(--warn)} .pill.waiting_approval{background:var(--signal);color:var(--on-signal);border-color:var(--signal-edge);font-weight:600}
.pill.done{color:var(--ok)} .pill.failed,.pill.stopped{color:var(--bad)}
.btn{display:inline-block;border:1px solid var(--ink);background:var(--ink);color:var(--paper);border-radius:10px;padding:8px 14px;font:inherit;cursor:pointer;text-decoration:none}
.linkish{border:0;background:none;padding:0;font:inherit;color:inherit;text-decoration:underline;cursor:pointer}
.btn.light{background:transparent;color:var(--ink)}
.btn.go{background:var(--signal);border-color:var(--signal-edge);color:var(--on-signal);font-weight:600}
.btn.go:hover{background:var(--signal-hover)}.btn.light:hover{background:var(--stone)}.btn{min-height:44px;display:inline-flex;align-items:center;justify-content:center;gap:6px}
form.inline{display:inline}
input,textarea,select{font:inherit;width:100%;padding:9px 11px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
textarea{min-height:110px}
details.change{margin:10px 0}details.change summary{cursor:pointer;color:var(--signal-text);font-weight:600;min-height:24px}details.change label{display:block;margin-top:8px;font-size:.9em}
label{display:block;font-weight:600;margin:14px 0 6px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.row input{flex:1;min-width:160px}
table{width:100%;border-collapse:collapse;font-size:14px}
td,th{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}
pre{white-space:pre-wrap;word-break:break-word;background:var(--stone);padding:10px 12px;border-radius:10px;font-size:13px;margin:6px 0}
.step{display:flex;gap:10px;padding:8px 0;border-bottom:1px dashed var(--line)}
.step .dot{flex:none;width:10px;height:10px;border-radius:50%;margin-top:7px;background:var(--muted)}
.step .dot.allow{background:var(--ok)} .step .dot.ask{background:var(--signal);box-shadow:0 0 0 1px var(--signal-edge)} .step .dot.block{background:var(--bad)}
.result{white-space:pre-wrap}
.empty{color:var(--muted);padding:12px 0}
.skip{position:absolute;left:12px;top:-80px;z-index:9;background:var(--ink);color:var(--paper);padding:10px 16px;border-radius:8px;font-weight:600;text-decoration:none}
.skip:focus{top:12px}
main:focus{outline:none}
.tbl{overflow-x:auto;max-width:100%}
.tbl:focus-visible,.btn:focus-visible,a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
@media (prefers-reduced-motion: no-preference){.btn{transition:background-color .15s ease}}
.linkish{min-height:24px}
.live{display:flex;gap:6px 12px;flex-wrap:wrap;align-items:center;background:var(--stone);border-radius:10px;padding:8px 12px;font-size:14px;margin:0 0 12px}
.err{border-left:5px solid var(--bad)}
${MARKDOWN_CSS}`;

// Kip's mark (small-size version): Ink speech-bubble face on a Butter tile, family-green antenna dot.
const MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="16" fill="#F4CF5D"/><line x1="32" y1="10" x2="32" y2="16" stroke="#141517" stroke-width="3" stroke-linecap="round"/><circle cx="32" cy="9.5" r="3.6" fill="#1F6B4E"/><path d="M22 16h20a11 11 0 0 1 11 11v8a11 11 0 0 1-11 11H27l-8 7v-7.6A11 11 0 0 1 11 35v-8a11 11 0 0 1 11-11z" fill="#141517"/><path d="M21.5 31.5c1.4-2.8 5.6-2.8 7 0M35.5 31.5c1.4-2.8 5.6-2.8 7 0" fill="none" stroke="#EFEDE7" stroke-width="3" stroke-linecap="round"/><path d="M28.5 37.5c2 1.8 5 1.8 7 0" fill="none" stroke="#EFEDE7" stroke-width="2.6" stroke-linecap="round"/></svg>`;
const LOGO = raw(MARK_SVG);
const FAVICON = `data:image/svg+xml,${encodeURIComponent(MARK_SVG.replace(' aria-hidden="true"', ""))}`;

/**
 * The one script Kip's pages run: on a run that is still going, it listens for
 * live updates and shows the answer as it is written. Pages allow only this
 * exact script, by its hash, so nothing else can run (see LIVE_SCRIPT_HASH).
 * Without it the page still works: it reloads itself every few seconds.
 */
export const LIVE_SCRIPT = `(()=>{const b=document.getElementById("live-answer");if(!b||!window.EventSource)return;const t=b.querySelector("[data-text]");const s=new EventSource(location.pathname.replace(/\\/$/,"")+"/events");s.addEventListener("text",e=>{b.hidden=false;t.textContent=JSON.parse(e.data).text});s.addEventListener("change",()=>{s.close();location.reload()})})();`;
export const LIVE_SCRIPT_HASH = `sha256-${createHash("sha256").update(LIVE_SCRIPT).digest("base64")}`;

export function page(opts: { title: string; active?: string; user?: string; waiting?: number; refresh?: number; live?: boolean; business: string }, body: Html) {
  const nav = [
    ["/", "Home"], ["/approvals", "Needs your OK"], ["/runs", "Work"], ["/outbox", "Outbox"],
    ["/contacts", "Contacts"], ["/notes", "Notes"], ["/rules", "Policy engine"], ["/settings/ai", "AI model"], ["/activity", "Activity"],
  ];
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${opts.title} · Kip</title><link rel="icon" href="${FAVICON}"><meta name="theme-color" content="#F4CF5D">${opts.refresh ? raw(opts.live ? `<noscript><meta http-equiv="refresh" content="${opts.refresh}"></noscript>` : `<meta http-equiv="refresh" content="${opts.refresh}">`) : ""}<style>${raw(CSS)}</style></head>
<body><a class="skip" href="#main">Skip to content</a><header class="top"><a class="brand" href="/">${LOGO} kip</a><span class="muted small">for ${opts.business}</span>
${opts.user ? html`<nav>${nav.map(([href, label]) => html`<a href="${href}"${opts.active === href ? raw(' aria-current="page"') : ""}>${label}${href === "/approvals" && opts.waiting ? html`<span class="count">${opts.waiting}</span>` : ""}</a>`)}</nav>
<span style="margin-left:auto" class="small muted">${opts.user} · <form method="post" action="/logout" style="display:inline"><button class="linkish">Sign out</button></form></span>` : ""}</header>
<main id="main" tabindex="-1">${raw(accessible(body.s))}</main>${opts.live ? raw(`<script>${LIVE_SCRIPT}</script>`) : ""}</body></html>`.s;
}

/**
 * Small fixes applied to every page body: a <label> written just before its
 * field is tied to it (for= and id=), and tables scroll inside their own box
 * on narrow screens instead of pushing the whole page sideways.
 */
export function accessible(body: string) {
  let n = 0;
  const linked = body.replace(
    /<label((?:(?!\bfor=)[^>])*)>([\s\S]*?)<\/label>(\s*)<(input|textarea|select)\b((?:(?!\bid=)[^>])*)>/g,
    (_m, la: string, text: string, gap: string, tag: string, attrs: string) => {
      const id = `f${++n}`;
      return `<label${la} for="${id}">${text}</label>${gap}<${tag} id="${id}"${attrs}>`;
    },
  );
  let t = 0;
  return linked.replace(/<table\b/g, () => `<div class="tbl" role="region" aria-label="Table ${++t}" tabindex="0"><table`).replace(/<\/table>/g, "</table></div>");
}
