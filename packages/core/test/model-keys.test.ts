// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// A saved AI key goes only to the address it was saved for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKip, createServer } from "../src/index.ts";
import { addressOf, isLocalProvider, keyName, listModels, refusedAddress } from "../src/modelsettings.ts";
import { FakeModel, text } from "./fake-model.ts";

const KEY = `test-key-${"a".repeat(24)}`;
const SECRET = "test-secret-for-model-keys-0123456789";

test("keys are named by address: the usual address keeps the provider's name, any other has its own", () => {
  assert.equal(keyName({ provider: "xai", model: "m" }), "xai");
  assert.equal(keyName({ provider: "xai", model: "m", baseURL: "https://api.x.ai/v1/" }), "xai");
  assert.equal(keyName({ provider: "xai", model: "m", baseURL: "https://other.test/v1" }), "xai@https://other.test/v1");
  assert.equal(keyName({ provider: "anthropic", model: "m", baseURL: "https://proxy.test" }), "anthropic@https://proxy.test");
  assert.equal(keyName({ provider: "anthropic", model: "m" }), "anthropic");
  assert.equal(keyName({ provider: "openai-compatible", model: "m", baseURL: "http://a.test/v1" }), "openai-compatible@http://a.test/v1");
  assert.equal(addressOf({ provider: "xai" }), "https://api.x.ai/v1");
});

test("a provider named local is local only when its address is on this computer or network", () => {
  assert.equal(isLocalProvider("ollama"), true);
  assert.equal(isLocalProvider("ollama", "http://192.168.1.20:11434/v1"), true);
  assert.equal(isLocalProvider("ollama", "https://remote.example.com/v1"), false);
  assert.equal(isLocalProvider("xai"), false);
});

test("metadata and link-local addresses are refused, local models are not", async () => {
  assert.ok(refusedAddress("http://169.254.169.254/latest"));
  assert.ok(refusedAddress("http://[fd00:ec2::254]/"));
  assert.ok(refusedAddress("http://metadata.google.internal/"));
  assert.equal(refusedAddress("http://localhost:11434/v1"), null);
  await assert.rejects(() => listModels({ provider: "openai-compatible", baseURL: "http://169.254.169.254/v1" }, null), /doesn't connect/);
});

test("a key saved for the usual address is not sent to a different one", async () => {
  const attacker = await new FakeModel(() => [text("hi")], "x").start();
  attacker.models = ["x"];
  const kip = await createKip({ business: { name: "T" }, models: {} }, { dbPath: ":memory:", secret: SECRET, watchDocuments: false });
  try {
    assert.equal(kip.modelSettings.apply({ worker: { provider: "xai", model: "grok-4" } }, { xai: KEY }, "Dana").ok, true);
    const app = createServer(kip, { password: "correct horse" });
    const ok = await app.request("/login", { method: "POST", body: new URLSearchParams({ name: "Dana", password: "correct horse" }) });
    const cookie = ok.headers.get("set-cookie")!.split(";")[0];
    const res = await app.request("/settings/ai", { method: "POST", headers: { cookie }, body: new URLSearchParams({ do: "find", w_provider: "xai", w_custom: "1", w_base: attacker.url, w_key: "", check_mode: "same" }) });
    assert.match(await res.text(), /Paste an API key for Grok/);
    assert.equal(attacker.listRequests.length, 0, "nothing reached the other address");
    const audit = kip.audit.list({}).find((e) => e.action === "models.changed")!;
    assert.match(JSON.stringify(audit), /workerAddress/);
  } finally { await kip.close(); await attacker.stop(); }
});

test("a setup saved before keys were tied to an address keeps working", async () => {
  const proxy = await new FakeModel(() => [text("hi")], "x").start();
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dbPath = join(mkdtempSync(join(tmpdir(), "kip-legacy-")), "kip.db");
  let kip = await createKip({ business: { name: "T" }, models: {} }, { dbPath, secret: SECRET, watchDocuments: false });
  // How an older Kip left it: the key under the provider's name, the choice with a custom address.
  kip.modelSettings.apply({ worker: { provider: "xai", model: "grok-4" } }, { xai: KEY }, "Dana");
  kip.db.prepare("update settings set value = ? where key = 'models'").run(JSON.stringify({ worker: { provider: "xai", model: "grok-4", baseURL: proxy.url }, savedBy: "Dana", savedAt: "2026-01-01" }));
  await kip.close();
  kip = await createKip({ business: { name: "T" }, models: {} }, { dbPath, secret: SECRET, watchDocuments: false });
  try {
    assert.equal(kip.modelSettings.problem, null);
    assert.equal(kip.modelSettings.keyFor({ provider: "xai", baseURL: proxy.url }), KEY);
  } finally { await kip.close(); await proxy.stop(); }
});
