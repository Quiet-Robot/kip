// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Runs only when a Quiet Robot Sandboxes key is set:
//   QR_API_KEY=qr_live_... QR_BASE_URL=http://localhost:3000 npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { QuietRobotSandboxes } from "../src/index.ts";

const key = process.env.QR_API_KEY;

test("run_code goes through Quiet Robot Sandboxes", { skip: !key && "set QR_API_KEY to run against Sandboxes" }, async () => {
  const sbx = new QuietRobotSandboxes({ apiKey: key!, baseUrl: process.env.QR_BASE_URL });
  const r = await sbx.run({ language: "python", code: "rows=[(2,185),(1,75)]\nprint(max(sum(q*p for q,p in rows),300))", files: { "note.txt": "x" }, label: "test" });
  assert.equal(r.exitCode, 0, r.stderr);
  assert.equal(r.stdout.trim(), "445");
  assert.equal(r.where, "Quiet Robot Sandboxes");
  assert.match(r.sandboxId ?? "", /^sbx_/);
});
