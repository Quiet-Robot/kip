// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Sign-in, API and cookie behaviour behind a proxy and after sign-out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKip, createServer } from "../src/index.ts";

const login = (app: ReturnType<typeof createServer>, password: string, headers: Record<string, string> = {}) =>
  app.request("/login", { method: "POST", headers, body: new URLSearchParams({ name: "Dana", password }) });

test("a signed-out cookie stops working, and the cookie is Secure behind an https proxy", async () => {
  const kip = await createKip({ business: { name: "T" }, models: {}, webhooks: { hello: "a-long-enough-webhook-token-1234" } }, { dbPath: ":memory:", watchDocuments: false });
  try {
    const app = createServer(kip, { password: "correct horse", trustProxy: true, apiToken: "t".repeat(32) });
    const ok = await login(app, "correct horse", { "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.5" });
    const set = ok.headers.get("set-cookie")!;
    assert.match(set, /Secure/i);
    const cookie = set.split(";")[0];
    assert.equal((await app.request("/settings/ai", { headers: { cookie } })).status, 200);
    await app.request("/logout", { method: "POST", headers: { cookie } });
    assert.equal((await app.request("/settings/ai", { headers: { cookie } })).status, 302, "the copied cookie is refused");
    // The webhook token can ride in a header, not only the address.
    assert.equal((await app.request("/hooks/hello", { method: "POST", headers: { "x-kip-token": "wrong-token-wrong-token-wrong1", "content-type": "application/json" }, body: "{}" })).status, 404);
  } finally { await kip.close(); }
});

test("wrong API tokens are limited, and other people are not locked out by one", async () => {
  const kip = await createKip({ business: { name: "T" }, models: {} }, { dbPath: ":memory:", watchDocuments: false });
  try {
    const app = createServer(kip, { password: "correct horse", trustProxy: true, apiToken: "t".repeat(32) });
    const from = (ip: string, token: string) => app.request("/api/jobs", { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": ip } });
    for (let i = 0; i < 5; i++) assert.equal((await from("198.51.100.1", "nope")).status, 401);
    assert.equal((await from("198.51.100.1", "t".repeat(32))).status, 429, "that address waits");
    assert.equal((await from("198.51.100.2", "t".repeat(32))).status, 200, "another address does not");
    // Two addresses in one IPv6 /64 are one visitor.
    for (let i = 0; i < 5; i++) await login(app, "bad", { "x-forwarded-for": `2001:db8:1:2::${i + 1}` });
    assert.equal((await login(app, "correct horse", { "x-forwarded-for": "2001:db8:1:2:aaaa::9" })).status, 429);
  } finally { await kip.close(); }
});

test("a gateway signature can cover the body, so a changed body is refused", async () => {
  const { gatewaySignature } = await import("../src/index.ts");
  const { createHash } = await import("node:crypto");
  const kip = await createKip({ business: { name: "T" }, models: {} }, { dbPath: ":memory:", watchDocuments: false });
  try {
    const secret = "g".repeat(40);
    const user64 = Buffer.from("Dana").toString("base64url");
    const send = (app: ReturnType<typeof createServer>, signedBody: string, sentBody: string, claim = true) => {
      const ts = String(Date.now());
      const sig = gatewaySignature(secret, user64, ts, "POST", "/settings/ai", createHash("sha256").update(signedBody).digest("hex"));
      return app.request("/settings/ai", { method: "POST", body: sentBody, headers: { "content-type": "application/x-www-form-urlencoded", "x-kip-gateway-user": user64, "x-kip-gateway-ts": ts, "x-kip-gateway-sig": sig, ...(claim ? { "x-kip-gateway-body": "sha256" } : {}) } });
    };
    const app = createServer(kip, { password: "p", gatewaySecret: secret, gatewayRequireBody: true });
    assert.equal((await send(app, "do=reset", "do=reset")).status, 200, "signed in");
    assert.equal((await send(app, "do=reset", "do=save&w_provider=xai")).status, 302, "a different body is not signed in");
    // Without the claim, a body-requiring Kip refuses; an older gateway still works on a Kip that doesn't require it.
    assert.equal((await send(app, "do=reset", "do=reset", false)).status, 302);
  } finally { await kip.close(); }
});
