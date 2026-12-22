// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The AI model page: pick a provider, paste a key, find models, test, save.
// Keys must never come back to the browser or sit in the database in the clear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKip, createServer, type Kip } from "../src/index.ts";
import { FakeModel, call, text, isChecker, turnNo, type FakeRequest, type Block } from "./fake-model.ts";

const KEY = "xai-SECRET-key-0123456789abcdef";
const SECRET = "test-secret-for-model-keys-0123456789";

const readyOr = (fallback: (r: FakeRequest) => Block[]) => (r: FakeRequest) =>
  r.tools.some((t) => t.name === "report_ready") ? [call("report_ready", { ready: true })] : fallback(r);

async function signIn(app: ReturnType<typeof createServer>, name = "Dana") {
  const ok = await app.request("/login", { method: "POST", body: new URLSearchParams({ name, password: "correct horse" }) });
  return ok.headers.get("set-cookie")!.split(";")[0];
}

const post = (app: ReturnType<typeof createServer>, cookie: string, form: Record<string, string>) =>
  app.request("/settings/ai", { method: "POST", headers: { cookie }, body: new URLSearchParams(form) });

const draftOf = (page: string) => /name="draft" value="([^"]+)"/.exec(page)?.[1] ?? "";

async function fresh(dbPath: string, opts: { secret?: string } = {}) {
  return createKip({ business: { name: "Test Plumbing Co" }, models: {} }, { dbPath, secret: opts.secret ?? SECRET, watchDocuments: false });
}

test("AI model page: provider, key, find models, save; the key is never shown again and is stored encrypted", async () => {
  const grok = await new FakeModel(readyOr((r) => (isChecker(r)
    ? [call("decide", { covered: true, quote: "send it to sara@acme.test", confidence: 0.95, reason: "Asked." })]
    : turnNo(r) === 0 ? [call("send_email", { to: "sara@acme.test", subject: "Quote", body: "$445" })] : [text("Sent it.")])), "grok-4-fast").start();
  grok.models = ["grok-4", "grok-4-fast", "grok-2-image", "text-embedding-x"];
  const dbPath = join(mkdtempSync(join(tmpdir(), "kip-models-")), "kip.db");
  let kip: Kip = await fresh(dbPath);
  const pages: string[] = [];
  try {
    const app = createServer(kip, { password: "correct horse" });
    const cookie = await signIn(app);
    // With no AI model, Kip can't work: every page leads to the AI model page first.
    for (const path of ["/", "/jobs/ask", "/activity"]) {
      const r = await app.request(path, { headers: { cookie } });
      assert.equal(r.status, 302, path);
      assert.equal(r.headers.get("location"), "/settings/ai", path);
    }
    const first = await (await app.request("/settings/ai", { headers: { cookie } })).text();
    assert.match(first, /Grok \(xAI\)/);
    assert.match(first, /Kip needs an AI model to work/);

    // Find models: the key goes up once and the list comes back, without the key.
    let res = await post(app, cookie, { do: "find", w_provider: "xai", w_custom: "1", w_base: grok.url, w_key: KEY, check_mode: "same" });
    let page = await res.text(); pages.push(page);
    assert.equal(res.status, 200);
    assert.equal(grok.listRequests[0].headers.authorization, `Bearer ${KEY}`);
    assert.match(page, /<option value="grok-4-fast" selected>/, "a suggested model is picked");
    assert.doesNotMatch(page, /grok-2-image|text-embedding/, "models that can't chat are left out");
    assert.match(page, /Key entered \(not shown\)/);

    // Save: tests first with a real call that must use a tool, then switches.
    res = await post(app, cookie, { do: "save", draft: draftOf(page), w_provider: "xai", w_custom: "1", w_base: grok.url, w_key: "", w_model: "grok-4-fast", w_model_other: "", check_mode: "same" });
    page = await res.text(); pages.push(page);
    assert.equal(res.status, 200, page.match(/role="alert">([^<]*)/)?.[1]);
    assert.match(page, /Saved\. Kip uses this from its next step/);
    assert.match(page, /xAI Grok grok-4-fast/);
    assert.ok(grok.requests.some((q) => q.tools.some((t) => t.name === "report_ready") && JSON.stringify(q.body.tool_choice).includes("report_ready")));
    assert.equal(kip.models.providerLabel("cloud"), "xAI Grok");

    // Stored encrypted; the activity record names the change, not the key.
    const stored = kip.db.prepare("select value from secrets").get() as { value: string };
    assert.ok(stored.value.startsWith("v1.") && !stored.value.includes(KEY));
    const change = kip.audit.list({}).find((e) => e.action === "models.changed")!;
    assert.equal(change.actor, "person:Dana");
    assert.ok(!JSON.stringify(change.detail).includes(KEY));
    const activity = await app.request("/activity", { headers: { cookie } });
    assert.equal(activity.status, 200, "with a model, the other pages open again");
    pages.push(await activity.text());

    // The page now shows a saved key only by its last four characters.
    page = await (await app.request("/settings/ai", { headers: { cookie } })).text(); pages.push(page);
    assert.match(page, /Key saved \(…cdef\)/);
    for (const p of pages) assert.ok(!p.includes(KEY), "the key never comes back to the browser");

    // Kip works on it at once, Kip Check included.
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Send the quote, send it to sara@acme.test" }, wait: true });
    for (let i = 0; i < 100 && !["done", "failed"].includes(kip.engine.getRun(r0.id)!.status); i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(kip.engine.getRun(r0.id)!.status, "done", kip.engine.getRun(r0.id)!.error ?? "");
    assert.ok(grok.checkerRequests().length > 0);
    await kip.close();

    // After a restart the choice and key come back from the database.
    kip = await fresh(dbPath);
    assert.equal(kip.models.name("cloud"), "grok-4-fast");
    assert.equal(kip.modelSettings.problem, null);
    await kip.close();

    // With a different KIP_SECRET the key can't be read: Kip says so instead of guessing.
    kip = await fresh(dbPath, { secret: "a-different-secret-0123456789abcdef" });
    assert.equal(kip.models.has("cloud"), false);
    assert.match(kip.modelSettings.problem ?? "", /KIP_SECRET in \.env may have changed/);
  } finally { await kip.close(); await grok.stop(); }
});

test("AI model page: a model that can't use tools, or doesn't answer, isn't saved", async () => {
  const chatty = await new FakeModel(() => [text("Sure! I'm ready.")], "chatty-1").start();
  const kip = await fresh(":memory:");
  try {
    const app = createServer(kip, { password: "correct horse" });
    const cookie = await signIn(app);
    let res = await post(app, cookie, { do: "save", w_provider: "openai-compatible", w_base: chatty.url, w_key: "", w_model_other: "chatty-1", check_mode: "same" });
    let page = await res.text();
    assert.equal(res.status, 409);
    assert.match(page, /didn&#39;t use tools/);
    assert.match(page, /Not saved/);
    assert.equal(kip.models.has("cloud"), false);

    res = await post(app, cookie, { do: "test", w_provider: "openai", w_custom: "1", w_key: "sk-x", w_base: "http://127.0.0.1:1/v1", w_model_other: "gpt-5-mini", check_mode: "same" });
    page = await res.text();
    assert.match(page, /Didn&#39;t work/);
    assert.match(page, /couldn&#39;t reach OpenAI/);

    res = await post(app, cookie, { do: "find", w_provider: "openai", w_key: "", check_mode: "same" });
    assert.match(await res.text(), /Paste an API key for OpenAI first/);
  } finally { await kip.close(); await chatty.stop(); }
});

test("AI model page: Kip Check on its own provider, and nothing local is checked by a hosted model", async () => {
  const work = await new FakeModel(readyOr(() => [text("ok")]), "qwen3").start();
  work.models = ["qwen3", "qwen3:4b"];
  const claude = await new FakeModel(readyOr(() => [text("ok")]), "claude-haiku-5-5").start();
  claude.models = ["claude-haiku-5-5", "claude-sonnet-5-5"];
  const kip = await fresh(":memory:");
  try {
    const app = createServer(kip, { password: "correct horse" });
    const cookie = await signIn(app);
    // Grok for the work, Claude for Kip Check.
    let res = await post(app, cookie, { do: "find", w_provider: "xai", w_custom: "1", w_base: work.url, w_key: KEY, check_mode: "other", c_provider: "anthropic", c_custom: "1", c_base: claude.url, c_key: "sk-ant-test-key-123456" });
    let page = await res.text();
    assert.match(page, /name="c_model"><option value="claude-haiku-5-5" selected>/, "Kip Check picks the small model");
    res = await post(app, cookie, { do: "save", draft: draftOf(page), w_provider: "xai", w_custom: "1", w_base: work.url, w_model: "qwen3", check_mode: "other", c_provider: "anthropic", c_custom: "1", c_base: claude.url, c_model: "claude-haiku-5-5" });
    page = await res.text();
    assert.equal(res.status, 200, page.match(/role="alert">([^<]*)/)?.[1]);
    assert.equal(kip.models.providerLabel("cloud", "checker"), "Claude");
    assert.equal(kip.models.deciderName("cloud"), "claude-haiku-5-5");
    const h = claude.requests.at(-1)!.headers;
    assert.ok(`${h["x-api-key"]} ${h.authorization}`.includes("sk-ant-test-key-123456"), "Kip Check's own key goes to its own provider");

    // Ollama on this computer does the work: Kip Check may not be a hosted model.
    res = await post(app, cookie, { do: "save", w_provider: "ollama", w_base: work.url, w_model_other: "qwen3", check_mode: "other", c_provider: "anthropic", c_custom: "1", c_base: claude.url, c_model_other: "claude-haiku-5-5" });
    page = await res.text();
    assert.equal(res.status, 409);
    assert.match(page, /Kip Check&#39;s must too/);
    assert.equal(kip.models.providerLabel("cloud", "checker"), "Claude", "nothing changed");

    // Ollama for both: everything stays on this computer.
    res = await post(app, cookie, { do: "save", w_provider: "ollama", w_base: work.url, w_model_other: "qwen3", check_mode: "same" });
    assert.equal(res.status, 200);
    assert.equal(kip.models.has("cloud"), false);
    assert.equal(kip.models.name("local"), "qwen3");

    // Back to the config file.
    res = await post(app, cookie, { do: "reset" });
    assert.match(await res.text(), /back to the models in kip.config.json/);
    assert.equal(kip.models.has("local"), false);
  } finally { await kip.close(); await work.stop(); await claude.stop(); }
});

test("AI model page: a key typed by one person isn't usable by another, and a managed Kip can't be changed here", async () => {
  const grok = await new FakeModel(readyOr(() => [text("ok")]), "grok-4").start();
  grok.models = ["grok-4"];
  const kip = await fresh(":memory:");
  try {
    const app = createServer(kip, { password: "correct horse" });
    const dana = await signIn(app, "Dana");
    const page = await (await post(app, dana, { do: "find", w_provider: "xai", w_custom: "1", w_base: grok.url, w_key: KEY, check_mode: "same" })).text();
    const sam = await signIn(app, "Sam");
    const res = await post(app, sam, { do: "save", draft: draftOf(page), w_provider: "xai", w_custom: "1", w_base: grok.url, w_model: "grok-4", check_mode: "same" });
    assert.match(await res.text(), /Paste an API key for Grok/);
    assert.equal(kip.models.has("cloud"), false);
  } finally { await kip.close(); }

  process.env.KIP_MODELS_MANAGED = "1";
  const hosted = await fresh(":memory:");
  try {
    const app = createServer(hosted, { password: "correct horse" });
    const cookie = await signIn(app);
    const page = await (await app.request("/settings/ai", { headers: { cookie } })).text();
    assert.match(page, /Managed by your Quiet Robot account/);
    assert.doesNotMatch(page, /name="w_key"/);
    const res = await post(app, cookie, { do: "save", w_provider: "xai", w_custom: "1", w_base: grok.url, w_key: KEY, w_model_other: "grok-4", check_mode: "same" });
    assert.equal(res.status, 409);
    assert.equal(hosted.models.has("cloud"), false);
    assert.equal(hosted.db.prepare("select count(*) as n from secrets").get()!.n, 0, "no key enters a managed Kip");
  } finally { delete process.env.KIP_MODELS_MANAGED; await hosted.close(); await grok.stop(); }
});
