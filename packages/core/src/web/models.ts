// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The AI model page: pick a provider, paste a key, find its models, test
// them with a real call, save. No scripts (the pages allow none), so each
// button is a form post that shows the page again with what it found.
//
// A key typed here is never sent back to the browser. Between button presses
// it waits in memory for the person who typed it (30 minutes at most); on
// Save it is encrypted into Kip's database (modelsettings.ts).
import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import type { Kip } from "../app.ts";
import { PICKER_PROVIDERS, isLocalProvider, keyName, listModels, suggestedModel, testModel, type ModelChoice, type TestResult } from "../modelsettings.ts";
import { plainError } from "../models.ts";
import { PRESETS, providerId } from "../providers.ts";
import { html, type Html } from "./html.ts";

type Render = (c: Context, title: string, active: string, body: Html, refresh?: number, status?: 200 | 409) => Response | Promise<Response>;

interface RoleForm { provider: string; baseURL: string; model: string }
interface State {
  worker: RoleForm;
  checkMode: "same" | "other";
  checker: RoleForm;
  lists: { w?: string[]; c?: string[] };
  listErrors: { w?: string; c?: string };
  tests: { w?: TestResult; c?: TestResult };
  message?: { ok: boolean; text: string };
  draft: string;
  typed: string[];
}

const DRAFT_MS = 30 * 60_000;

export function modelRoutes(app: Hono, kip: Kip, render: Render, who: (c: Context) => string | null) {
  const s = kip.modelSettings;
  // Keys typed but not saved yet, per person. Never written anywhere.
  const drafts = new Map<string, { user: string; keys: Record<string, string>; lists: Record<string, string[]>; until: number }>();
  const draftFor = (id: string, user: string) => {
    const t = Date.now();
    for (const [k, d] of drafts) if (d.until < t) drafts.delete(k);
    const d = drafts.get(id);
    if (d && d.user === user) { d.until = t + DRAFT_MS; return { id, d }; }
    const fresh = randomBytes(18).toString("base64url");
    const nd = { user, keys: {} as Record<string, string>, lists: {} as Record<string, string[]>, until: t + DRAFT_MS };
    drafts.set(fresh, nd);
    return { id: fresh, d: nd };
  };

  /** The form as it stands now: what was saved, or what Kip is running with. */
  const initial = (): State => {
    const saved = s.saved();
    const fromRunning = (): RoleForm => {
      const route = kip.models.has("cloud") ? "cloud" : "local";
      const rc = kip.models.config[route];
      return { provider: providerId(rc?.provider) ?? "anthropic", baseURL: rc?.baseURL ?? "", model: kip.models.has(route) ? kip.models.name(route) : "" };
    };
    const worker = saved ? { provider: saved.worker.provider, baseURL: saved.worker.baseURL ?? "", model: saved.worker.model } : fromRunning();
    const checker = saved?.checker ? { provider: saved.checker.provider, baseURL: saved.checker.baseURL ?? "", model: saved.checker.model } : { ...worker, model: "" };
    if (!saved && !kip.models.has("cloud") && !kip.models.has("local")) worker.model = "claude-haiku-5-5";
    return { worker, checkMode: saved?.checker ? "other" : "same", checker, lists: {}, listErrors: {}, tests: {}, draft: "", typed: [] };
  };

  const choice = (r: RoleForm): ModelChoice => ({ provider: r.provider, model: r.model, ...(r.baseURL ? { baseURL: r.baseURL } : {}) });
  const label = (id: string) => PICKER_PROVIDERS.find((p) => p.id === id)?.label ?? id;

  const page = (c: Context, st: State, status: 200 | 409 = 200) => {
    const running = (["cloud", "local"] as const).filter((r) => kip.models.has(r)).map((r) =>
      html`<li>${r === "local" ? "On this computer" : "Main"}: <b>${kip.models.providerLabel(r)} ${kip.models.name(r)}</b>${kip.models.config[r]?.baseURL ? html` <span class="small muted">at ${kip.models.config[r]!.baseURL}</span>` : ""}${kip.models.same([r, "checker"], [r, "worker"]) ? "" : html`, Kip Check on ${kip.models.providerLabel(r, "checker")} ${kip.models.deciderName(r)}`}</li>`);
    const fast = kip.checker.fast;
    const fastLine = fast && kip.checker.fastSettings.on
      ? html`<li>Kip Check asks <b>${fast.name}</b> first${kip.checker.fastSettings.shadow ? " (watching only, it decides nothing yet)" : html`. When it isn't sure, ${kip.checker.fastSettings.unsure === "person" ? "a person decides" : "the model above decides"}`}.</li>`
      : "";
    const top = html`<h1>AI model</h1>
      <p class="lead">Pick the AI that does Kip's work, and the one that checks each action before it runs. Kip's rules and approvals work the same on any of them.</p>
      <div class="card"><b>Using now</b>${running.length ? html`<ul class="plain">${running}${fastLine}</ul>` : html`<p role="alert"><b>Kip needs an AI model to work.</b> Picking one is the first step: until then Kip can't do any work. It takes a minute.</p>`}
      ${s.saved() ? html`<p class="small muted">Chosen on this page by ${s.saved()!.savedBy}.</p>` : html`<p class="small muted">From kip.config.json and .env.</p>`}</div>
      ${s.problem ? html`<div class="card err" role="alert">${s.problem}</div>` : ""}`;
    if (s.managed) {
      return render(c, "AI model", "/settings/ai", html`${top}<div class="card"><b>Managed by your Quiet Robot account.</b> To change this Kip's AI or its key, open your Quiet Robot account, then Kip. Keys stay there and never reach this Kip.</div>`, undefined, status);
    }
    if (kip.config.demo) {
      return render(c, "AI model", "/settings/ai", html`${top}<div class="card">The demo can't change its AI. In your own Kip, this page lets you pick Claude, Grok, OpenAI, Gemini, a model on your computer and more.</div>`, undefined, status);
    }
    const role = (k: "w" | "c", r: RoleForm, title: string, help: Html) => {
      const id = providerId(r.provider) ?? "anthropic";
      const p = PICKER_PROVIDERS.find((x) => x.id === id);
      const name = keyName(choice(r));
      const typed = st.typed.includes(name);
      const hint = s.keyHint(choice(r));
      const list = st.lists[k];
      const base = r.baseURL || (id in PRESETS ? PRESETS[id].baseURL : "");
      const test = st.tests[k];
      return html`<h2>${title}</h2><p class="small muted">${help}</p>
        <label>Provider</label><select name="${k}_provider">${PICKER_PROVIDERS.map((x) => html`<option value="${x.id}" ${x.id === id ? "selected" : ""}>${x.label}</option>`)}</select>
        ${p?.needsKey !== false || id === "openai-compatible" ? html`<label>API key${p?.keyHelp ? html` <span class="muted small">(get one at ${p.keyHelp})</span>` : ""}</label>
          <input name="${k}_key" type="password" autocomplete="off" spellcheck="false" placeholder="${typed ? "Key entered (not shown)" : hint ? `Key saved (${hint}). Blank keeps it.` : id === "openai-compatible" ? "Only if the server needs one" : "Paste the key"}">` : html`<p class="small">No API key needed. Nothing leaves this computer${id === "vllm" || id === "llamacpp" ? " or your network" : ""}.</p>`}
        ${p?.local || id === "openai-compatible" ? html`<label>Address <span class="muted small">(change it if the server isn't at the usual place)</span></label><input name="${k}_base" value="${base}" placeholder="http://localhost:8000/v1" spellcheck="false">` : html`<label class="small"><input type="checkbox" name="${k}_custom" value="1" ${r.baseURL ? "checked" : ""}> Use a different address <span class="muted">(a proxy or gateway you run). Its key is kept separately, so enter it again.</span></label><input name="${k}_base" value="${r.baseURL}" placeholder="${id === "anthropic" ? "https://" : base}" spellcheck="false">`}
        ${list?.length ? html`<label>Model</label><select name="${k}_model">${list.map((m) => html`<option value="${m}" ${m === r.model ? "selected" : ""}>${m}</option>`)}</select>
            <label class="small">Or type a model name</label><input name="${k}_model_other" value="" spellcheck="false" placeholder="Leave blank to use the one picked above">`
          : html`<label>Model name</label><input name="${k}_model_other" value="${r.model}" spellcheck="false" placeholder="Press Find models to list them">`}
        ${st.listErrors[k] ? html`<p class="card err" role="alert">${st.listErrors[k]}</p>` : list && !list.length ? html`<p class="small muted">The provider listed no models. Type the model name.</p>` : ""}
        ${test ? html`<p class="card ${test.ok ? "" : "err"}" role="status"><span class="pill ${test.ok ? "done" : "failed"}">${test.ok ? "Works" : "Didn't work"}</span> ${test.message}</p>` : ""}`;
    };
    const body = html`${top}
      ${st.message ? html`<p class="card ${st.message.ok ? "" : "err"}" role="${st.message.ok ? "status" : "alert"}">${st.message.text}</p>` : ""}
      ${!s.canSaveKeys ? html`<p class="card err">KIP_SECRET isn't set in .env, so Kip can't save API keys safely. Run <span class="mono">kip setup</span> (it makes one), then restart Kip. Models on this computer still work without a key.</p>` : ""}
      <form method="post" action="/settings/ai" class="card" autocomplete="off">
        ${role("w", st.worker, "Main model", html`Does the work: reads your documents, does the math, drafts emails. Claude Haiku is a good, low-cost start.`)}
        <h2>Kip Check</h2><p class="small muted">Answers one question about each action before it runs: did you ask for this? A small, fast model is enough. Whatever it says, Kip's own rules come first, and anything it can't back up with your words goes to a person.</p>
        <label>Kip Check uses</label><select name="check_mode"><option value="same" ${st.checkMode === "same" ? "selected" : ""}>The same model as the main model</option><option value="other" ${st.checkMode === "other" ? "selected" : ""}>A different model (pick below, then press Find models)</option></select>
        ${st.checkMode === "other" ? role("c", st.checker, "Kip Check's model", html`On the same provider or another one.`) : ""}
        <div class="ask-actions">
          <button class="btn light" name="do" value="find">Find models</button>
          <button class="btn light" name="do" value="test">Test connection</button>
          <button class="btn go" name="do" value="save">Save</button>
        </div>
        <input type="hidden" name="draft" value="${st.draft}">
        <p class="small muted">Save tests the models first and only switches if they work. Keys are stored encrypted on this computer and never shown again.</p>
      </form>
      ${s.saved() ? html`<form method="post" action="/settings/ai"><input type="hidden" name="do" value="reset"><button class="linkish small">Go back to the models in kip.config.json</button></form>` : ""}
      <p class="small muted">Private data your rules keep on this computer only ever goes to a model on this computer. To add one next to a hosted model, see docs/MODELS.md.</p>`;
    return render(c, "AI model", "/settings/ai", body, undefined, status);
  };

  app.get("/settings/ai", (c) => page(c, initial()));

  app.post("/settings/ai", async (c) => {
    const user = who(c)!;
    if (s.managed || kip.config.demo) return page(c, initial(), 409);
    const b = await c.req.parseBody();
    const str = (k: string, max = 300) => (typeof b[k] === "string" ? (b[k] as string).trim().slice(0, max) : "");
    const act = str("do");
    if (act === "reset") {
      const r = s.reset(user);
      return page(c, { ...initial(), message: { ok: r.ok, text: r.message } }, r.ok ? 200 : 409);
    }
    const { id: draft, d } = draftFor(str("draft", 64), user);
    const readRole = (k: "w" | "c"): RoleForm => {
      const provider = providerId(str(`${k}_provider`)) ?? "anthropic";
      // A hosted provider is called at its own address unless the person ticks
      // "different address". A saved key only ever goes where it was saved for.
      const hosted = provider === "anthropic" || (provider in PRESETS && PRESETS[provider].where === "cloud");
      const base = hosted && str(`${k}_custom`) !== "1" ? "" : str(`${k}_base`, 500);
      const preset = provider in PRESETS ? PRESETS[provider].baseURL : "";
      return { provider, baseURL: base && base !== preset ? base : "", model: str(`${k}_model_other`, 200) || str(`${k}_model`, 200) };
    };
    const st: State = { worker: readRole("w"), checkMode: str("check_mode") === "other" ? "other" : "same", checker: readRole("c"), lists: {}, listErrors: {}, tests: {}, draft, typed: [] };
    if (st.checkMode === "other" && !str("c_provider")) st.checker = { ...st.worker, model: "" };
    // Keys typed just now join the draft; each provider (or other server's address) has its own.
    for (const k of ["w", "c"] as const) {
      const key = str(`${k}_key`, 400);
      if (key && (k === "w" || st.checkMode === "other")) d.keys[keyName(choice(k === "w" ? st.worker : st.checker))] = key;
    }
    const roles: ["w" | "c", RoleForm][] = [["w", st.worker], ...(st.checkMode === "other" ? [["c", st.checker] as ["c", RoleForm]] : [])];
    const keyOf = (r: RoleForm) => d.keys[keyName(choice(r))] ?? s.keyFor(choice(r));
    const routeOf = (r: RoleForm) => (isLocalProvider(r.provider, r.baseURL) ? "local" as const : "cloud" as const);
    const needKey = (r: RoleForm) => PICKER_PROVIDERS.find((p) => p.id === r.provider)?.needsKey && !keyOf(r);

    if (act === "find") {
      await Promise.all(roles.map(async ([k, r]) => {
        if (needKey(r)) { st.listErrors[k] = `Paste an API key for ${label(r.provider)} first.`; return; }
        try {
          const list = await listModels(choice(r), keyOf(r));
          d.lists[keyName(choice(r))] = list;
          if (!list.includes(r.model)) r.model = (k === "c" ? smallest(list, r.provider) : undefined) ?? suggestedModel(r.provider, list) ?? r.model;
        } catch (err) {
          st.listErrors[k] = `${plainError(routeOf(r), err, { label: label(r.provider), keyEnv: "the key above", local: routeOf(r) === "local" })} You can still type the model name.`;
        }
      }));
    } else if (act === "test" || act === "save") {
      for (const [k, r] of roles) {
        if (!r.model) { st.tests[k] = { ok: false, tools: false, ms: 0, message: "Pick or type a model first." }; continue; }
        if (needKey(r)) { st.tests[k] = { ok: false, tools: false, ms: 0, message: `Paste an API key for ${label(r.provider)}.` }; continue; }
        st.tests[k] = await testModel(choice(r), keyOf(r), routeOf(r));
      }
      if (act === "save") {
        const failed = roles.find(([k]) => !st.tests[k]?.ok);
        if (failed) {
          st.message = { ok: false, text: `Not saved: ${failed[0] === "w" ? "the main model" : "Kip Check's model"} didn't pass the test. Kip is still using what it had.` };
        } else {
          const fresh = Object.fromEntries(Object.entries(d.keys).filter(([n]) => roles.some(([, r]) => keyName(choice(r)) === n)));
          const r = s.apply({ worker: choice(st.worker), ...(st.checkMode === "other" ? { checker: choice(st.checker) } : {}) }, fresh, user);
          st.message = { ok: r.ok, text: r.message };
          if (r.ok) drafts.delete(draft);
        }
      }
    }
    st.typed = Object.keys(d.keys);
    // Lists found earlier stay, so the dropdowns stay put after a test.
    for (const [k, r] of roles) {
      const list = d.lists[keyName(choice(r))];
      if (list) st.lists[k] = r.model && !list.includes(r.model) ? [r.model, ...list] : list;
    }
    return page(c, st, st.message && !st.message.ok ? 409 : 200);
  });
}

/** For Kip Check, a small model when the list has one (it answers one short question). */
function smallest(list: string[], provider: string): string | undefined {
  if (provider === "anthropic") return list.find((m) => m.startsWith("claude-haiku"));
  return list.find((m) => /(mini|fast|flash|small|haiku|8b)\b/i.test(m));
}
