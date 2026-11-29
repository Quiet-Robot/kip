// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Append-only activity log. Each entry carries the hash of the one before it,
// so an edited or deleted row breaks the chain and verify() says where.
import { createHash } from "node:crypto";
import { all, now, one, run, type Db } from "./db.ts";

export interface AuditEntry {
  seq: number;
  at: string;
  run_id: string | null;
  actor: string;
  action: string;
  detail: Record<string, unknown>;
  prev_hash: string;
  hash: string;
}

const GENESIS = "0".repeat(64);

function digest(prev: string, at: string, runId: string | null, actor: string, action: string, detail: string) {
  return createHash("sha256").update([prev, at, runId ?? "", actor, action, detail].join("␟")).digest("hex");
}

export class Audit {
  constructor(private db: Db) {}

  log(action: string, detail: Record<string, unknown>, opts: { runId?: string | null; actor?: string } = {}) {
    const last = one<{ hash: string }>(this.db, "select hash from audit order by seq desc limit 1");
    const prev = last?.hash ?? GENESIS;
    const at = now();
    const d = JSON.stringify(detail);
    const actor = opts.actor ?? "kip";
    const hash = digest(prev, at, opts.runId ?? null, actor, action, d);
    run(this.db, "insert into audit (at, run_id, actor, action, detail, prev_hash, hash) values (?,?,?,?,?,?,?)",
      at, opts.runId ?? null, actor, action, d, prev, hash);
  }

  list(opts: { runId?: string; limit?: number; before?: number } = {}): AuditEntry[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.runId) { where.push("run_id = ?"); params.push(opts.runId); }
    if (opts.before) { where.push("seq < ?"); params.push(opts.before); }
    const rows = all<Omit<AuditEntry, "detail"> & { detail: string }>(this.db,
      `select * from audit ${where.length ? "where " + where.join(" and ") : ""} order by seq desc limit ?`,
      ...params, opts.limit ?? 200);
    return rows.map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
  }

  /** Recomputes the whole chain. Returns the first broken entry, if any. */
  verify(): { ok: true; count: number } | { ok: false; brokenAt: number; count: number } {
    const rows = all<{ seq: number; at: string; run_id: string | null; actor: string; action: string; detail: string; prev_hash: string; hash: string }>(
      this.db, "select * from audit order by seq asc");
    let prev = GENESIS;
    for (const r of rows) {
      if (r.prev_hash !== prev || digest(prev, r.at, r.run_id, r.actor, r.action, r.detail) !== r.hash) {
        return { ok: false, brokenAt: r.seq, count: rows.length };
      }
      prev = r.hash;
    }
    return { ok: true, count: rows.length };
  }
}
