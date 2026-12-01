// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The Apprentice page: what Kip would have done while it watched, today's few
// questions, and the starter setup it recommends, approved item by item.
// The same as JSON for another app (a phone, a daily email).
import type { Context, Hono } from "hono";
import type { Kip } from "../app.ts";
import { ANSWERS, type Answer, type LogEntry, type Question, type Recommendation } from "../apprentice.ts";
import { html, type Html } from "./html.ts";

type Render = (c: Context, title: string, active: string, body: Html, refresh?: number, status?: 200 | 409) => Response | Promise<Response>;

const WOULD: Record<LogEntry["would"], string> = { allow: "on its own", ask: "asked you", block: "refused" };
const ANSWER_WORDS: Record<Answer, string> = { auto: "fine on its own", ask: "ask first", never: "never" };
const KIND_TITLES: [Recommendation["kind"], string, string][] = [
  ["action", "Action settings", "Saved on the Rules page when you approve."],
  ["rule", "Rules Kip works out without AI", "Add an approved rule to policy.logic in kip.config.json. Kip tests it each time it starts. Money always asks you, whatever these say."],
  ["contact", "Contacts", "Saved as contacts when you approve, so Kip knows them."],
  ["memory", "Things to remember", "Saved to Notes when you approve."],
  ["job", "Repeated work", "Work Kip did the same way again and again."],
  ["document", "Documents to index", "Files Kip kept reading elsewhere. Copy them into the documents folder."],
  ["plugin", "Plugins", "Things Kip reached for and doesn't have."],
];

const isAnswer = (v: unknown): v is Answer => typeof v === "string" && (ANSWERS as string[]).includes(v);

/** JSON API routes. Registered with the other /api routes, behind the API token. */
export function apprenticeApi(app: Hono, kip: Kip) {
  const a = kip.apprentice;
  app.get("/api/apprentice", (c) => c.json({ on: a.on, settings: a.settings, stats: a.stats(), questions: a.questions() }));
  app.get("/api/apprentice/log", (c) => c.json(a.entries({ limit: Math.min(Math.max(Number(c.req.query("limit")) || 200, 1), 1000) })));
  app.post("/api/apprentice/answer", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { id?: unknown; answer?: unknown; note?: unknown; by?: unknown };
    if (typeof b.id !== "string" || !isAnswer(b.answer)) return c.json({ error: "id and answer (auto, ask or never) are needed" }, 400);
    const by = typeof b.by === "string" && b.by.trim() ? `api:${b.by.trim().slice(0, 60)}` : "api";
    const res = a.answer(b.id, b.answer, by, typeof b.note === "string" ? b.note : undefined);
    return c.json(res, res.ok ? 200 : 404);
  });
  app.get("/api/apprentice/report", (c) => c.json(a.recommendations(kip.engine.tools)));
}

/** The signed-in page. */
export function apprenticeRoutes(app: Hono, kip: Kip, render: Render, who: (c: Context) => string | null) {
  const a = kip.apprentice;

  const questionCard = (q: Question, back = "/apprentice") => html`<form method="post" action="/apprentice/answer" class="card ask">
    <input type="hidden" name="id" value="${q.id}"><input type="hidden" name="back" value="${back}">
    <p><b>${q.text}</b></p>
    ${q.would !== "block" ? html`<p class="small muted">Why: ${q.reason}</p>` : ""}
    <label class="small">A note for Kip (optional)</label><input name="note" maxlength="500" placeholder="e.g. Fine for Acme, but ask for anyone new">
    <p class="row">${q.options.map((o) => html`<button class="btn ${o.answer === "never" ? "light" : ""}" name="answer" value="${o.answer}">${o.label}</button> `)}</p>
  </form>`;

  const recCard = (r: Recommendation) => html`<div class="card">
    <b>${r.title}</b> ${r.status !== "new" ? html`<span class="pill ${r.status === "approved" ? "done" : ""}">${r.status}</span>` : ""}
    <p class="small muted">${r.why}</p>
    ${r.change.type === "logic" ? html`<pre class="mono pre">${JSON.stringify(r.change.rule, null, 2)}</pre>` : r.change.type === "info" ? html`<p class="small">${r.change.detail}</p>` : ""}
    ${r.status === "new" ? html`<form method="post" action="/apprentice/report/${r.id}" class="row">
      <button class="btn go" name="decision" value="approve">Approve</button> <button class="btn light" name="decision" value="dismiss">Dismiss</button></form>` : ""}
  </div>`;

  app.get("/apprentice", (c) => {
    const s = a.stats();
    const qs = a.questions();
    const recs = a.recommendations(kip.engine.tools);
    const log = a.entries({ limit: 100 });
    const msg = c.req.query("msg");
    return render(c, "Apprentice", "/apprentice", html`<h1>Apprentice</h1>
      <p class="lead">${a.on
        ? "Kip is learning your business. It looks things up, works things out and writes drafts in the Outbox, but it doesn't change, send or pay anything. It notes what it would have done, so you can tell it what's right."
        : "Apprentice mode is off: Kip works normally. What it noted while it watched is kept below."}</p>
      ${msg ? html`<p class="pill done">${msg}</p>` : ""}
      <div class="card"><b>${s.logged} thing${s.logged === 1 ? "" : "s"} Kip would have done</b>${s.days ? html` over ${s.days} day${s.days === 1 ? "" : "s"}` : ""} · ${s.answered} answered · ${s.reads} lookups.
        ${a.on ? html`<p class="small muted">To go live, set <span class="mono">"apprentice": false</span> in kip.config.json (or remove it) and restart Kip. Approve what you want from the report first.</p>` : ""}</div>
      <h2>Today's questions</h2>
      ${qs.length ? qs.map((q) => questionCard(q)) : html`<p class="empty">${s.logged > s.answered ? "That's all for today. More tomorrow." : "Nothing to ask yet."}</p>`}
      <h2>What Kip recommends</h2>
      <p class="small muted">Worked out from your answers, without AI. Nothing changes until you approve it.</p>
      ${recs.length ? KIND_TITLES.map(([kind, title, note]) => {
        const list = recs.filter((r) => r.kind === kind);
        return list.length ? html`<h3>${title}</h3><p class="small muted">${note}</p>${list.map(recCard)}` : "";
      }) : html`<p class="empty">Answer a few questions and Kip's suggestions show up here.</p>`}
      <h2>Everything Kip noted</h2>
      ${log.length ? html`<table><tr><th>When</th><th>What Kip would have done</th><th>Kip would have</th><th>Your answer</th></tr>
        ${log.map((e) => html`<tr><td class="small">${e.created_at.slice(0, 16).replace("T", " ")}</td><td>${e.summary}<div class="small muted">${e.tool}${e.run_id ? html` · <a href="/runs/${e.run_id}">work</a>` : ""}</div></td>
          <td>${WOULD[e.would]}<div class="small muted">${e.would_reason}</div></td>
          <td>${e.answer ? html`${ANSWER_WORDS[e.answer]}<div class="small muted">${e.answered_by}${e.note ? `: ${e.note}` : ""}</div>` : html`<form method="post" action="/apprentice/answer" class="inline"><input type="hidden" name="id" value="${e.id}">
            <select name="answer" aria-label="Your answer" required><option value="">Pick one</option>${ANSWERS.map((x) => html`<option value="${x}">${ANSWER_WORDS[x]}</option>`)}</select> <button class="btn light">Save</button></form>`}</td></tr>`)}</table>`
        : html`<p class="empty">Nothing yet. Ask Kip for some work and it will note what it would have done.</p>`}`);
  });

  app.post("/apprentice/answer", async (c) => {
    const b = await c.req.parseBody();
    if (typeof b.id !== "string" || !isAnswer(b.answer)) return c.redirect("/apprentice");
    const res = a.answer(b.id, b.answer, who(c)!, typeof b.note === "string" ? b.note : undefined);
    return c.redirect(`/apprentice?msg=${encodeURIComponent(res.message)}`);
  });

  app.post("/apprentice/report/:id", async (c) => {
    const b = await c.req.parseBody();
    const res = a.decide(c.req.param("id"), b.decision === "approve", who(c)!, { setToolMode: (tool, mode, by) => kip.setToolMode(tool, mode, by) }, kip.engine.tools);
    return c.redirect(`/apprentice?msg=${encodeURIComponent(res.message)}`);
  });
}
