// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// A signed activity log can't be rewritten by someone who only has the database file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { openDb } from "../src/db.ts";
import { Audit } from "../src/audit.ts";

test("entries written before a key keep working, and a rewrite can't be made without the key", () => {
  const db = openDb(":memory:");
  new Audit(db).log("a", {});
  const signed = new Audit(db, "secret-one-0123456789");
  signed.log("b", { x: 1 });
  signed.log("c", {});
  assert.deepEqual(signed.verify(), { ok: true, count: 3 });
  // An attacker rewrites the last entry and recomputes a plain hash.
  const rows = db.prepare("select * from audit order by seq").all() as { seq: number; at: string; run_id: null; actor: string; action: string; prev_hash: string }[];
  const last = rows[2];
  const detail = '{"forged":true}';
  const hash = createHash("sha256").update([last.prev_hash, last.at, "", last.actor, last.action, detail].join("␟")).digest("hex");
  db.prepare("update audit set detail = ?, hash = ? where seq = ?").run(detail, hash, last.seq);
  assert.deepEqual(signed.verify(), { ok: false, brokenAt: 3, count: 3 });
  // Another key can't vouch for the log either.
  const db2 = openDb(":memory:");
  new Audit(db2, "secret-one-0123456789").log("a", {});
  assert.equal(new Audit(db2, "a-different-secret-0123").verify().ok, false);
});
