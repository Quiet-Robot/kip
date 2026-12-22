// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Append-only activity log. Each entry carries the hash of the one before it,
// so an edited or deleted row breaks the chain and verify() says where.
// With a key (made from KIP_SECRET) each hash is also signed, so someone who
// can only write the database file can't rewrite history and recompute it.
// Entries written before there was a key keep their plain hashes.
import { createHash, createHmac, hkdfSync } from "node:crypto";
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

const KEYED = "k1.";

function digest(prev: string, at: string, runId: string | null, actor: string, action: string, detail: string, key?: Buffer) {
  const text = [prev, at, runId ?? "", actor, action, detail].join("␟");
  return key ? KEYED + createHmac("sha256", key).update(text).digest("hex") : createHash("sha256").update(text).digest("hex");
}

export class Audit {
  private key?: Buffer;
  /** `secret` is KIP_SECRET. Without one, entries are chained but not signed. */
  constructor(private db: Db, secret?: string) {
    if (secret) this.key = Buffer.from(hkdfSync("sha256", secret, "kip-audit", "activity log chain", 32));
  }

  log(action: string, detail: Record<string, unknown>, opts: { runId?: string | null; actor?: string } = {}) {
    const last = one<{ hash: string }>(this.db, "select hash from audit order by seq desc limit 1");
    const prev = last?.hash ?? GENESIS;
    const at = now();
    const d = JSON.stringify(detail);
    const actor = opts.actor ?? "kip";
    const hash = digest(prev, at, opts.runId ?? null, actor, action, d, this.key);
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

  /**
   * One row of the chain. A signed row is checked with the key (without it, only its link can be);
   * a plain row is only allowed before the first signed one.
   */
  private rowHolds(r: { at: string; run_id: string | null; actor: string; action: string; detail: string; prev_hash: string; hash: string }, prev: string, keyed: boolean, signedBefore: boolean) {
    if (r.prev_hash !== prev) return false;
    if (keyed) return !this.key || digest(prev, r.at, r.run_id, r.actor, r.action, r.detail, this.key) === r.hash;
    return !signedBefore && digest(prev, r.at, r.run_id, r.actor, r.action, r.detail) === r.hash;
  }

  /** Recomputes the whole chain. Returns the first broken entry, if any. */
  verify(): { ok: true; count: number } | { ok: false; brokenAt: number; count: number } {
    const rows = all<{ seq: number; at: string; run_id: string | null; actor: string; action: string; detail: string; prev_hash: string; hash: string }>(
      this.db, "select * from audit order by seq asc");
    let prev = GENESIS;
    let signed = false;
    for (const r of rows) {
      const keyed = r.hash.startsWith(KEYED);
      if (!this.rowHolds(r, prev, keyed, signed)) return { ok: false, brokenAt: r.seq, count: rows.length };
      signed ||= keyed;
      prev = r.hash;
    }
    return { ok: true, count: rows.length };
  }
}
