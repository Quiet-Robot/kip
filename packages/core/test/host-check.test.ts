// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Kip answers only to names it was given, so another site can't reach it by pointing a name at this computer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKip, createServer, hostAllowed } from "../src/index.ts";

test("hostAllowed: own names and addresses pass, other public names don't", () => {
  for (const h of ["localhost:8484", "127.0.0.1:8484", "[::1]:8484", "192.168.1.20", "office-pc:8484", "kip.local", "printer.lan", undefined]) assert.equal(hostAllowed(h), true, String(h));
  for (const h of ["evil.example", "evil.example:8484", "127.0.0.1.evil.example", "localhost.evil.example"]) assert.equal(hostAllowed(h), false, h);
  assert.equal(hostAllowed("kip.mybusiness.com", ["kip.mybusiness.com"]), true);
});

test("a request under an unknown name is refused before anything else", async () => {
  const kip = await createKip({ business: { name: "T" }, models: {} }, { dbPath: ":memory:", watchDocuments: false });
  try {
    const app = createServer(kip, { password: "correct horse" });
    const res = await app.request("/login", { headers: { host: "evil.example:8484" } });
    assert.equal(res.status, 421);
    assert.match(await res.text(), /KIP_ALLOWED_HOSTS/);
    assert.equal((await app.request("/login", { headers: { host: "localhost:8484" } })).status, 200);
    const proxied = createServer(kip, { password: "correct horse", trustProxy: true });
    assert.equal((await proxied.request("/login", { headers: { host: "kip.mybusiness.com" } })).status, 200);
    const named = createServer(kip, { password: "correct horse", allowedHosts: ["kip.mybusiness.com"] });
    assert.equal((await named.request("/login", { headers: { host: "kip.mybusiness.com" } })).status, 200);
  } finally { await kip.close(); }
});
