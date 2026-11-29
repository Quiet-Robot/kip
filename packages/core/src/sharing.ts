// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Sharing Kip Check decisions with Quiet Robot, to help train a better
// decision model. Off unless the owner turns it on (KIP_SHARE_URL and
// KIP_SHARE_TOKEN; see docs/SHARING.md).
//
// When it is on, each check becomes one record: the owner's words, the
// action, Kip Check's answer, and what the person did with it (approved,
// changed, declined). Personal data is replaced before a record is saved
// here, so nothing personal is ever queued or sent:
//
//   private data the data rules find (any kind)   [SSN_1], [CARD_1], ...
//   email addresses                                [EMAIL_1], ...
//   phone numbers                                  [PHONE_1], ...
//   names of saved contacts, and the business      [NAME_1], ..., [BUSINESS]
//
// The same value gets the same placeholder across one record, so "the owner
// named this address" can still be learned. Records wait in this database and
// are sent in small batches over HTTPS. The other side only accepts new
// records; nothing is ever read back.
import { all, now, one, run, type Db } from "./db.ts";
import type { DataRules } from "./datarules.ts";

export interface ShareConfig {
  url: string;
  token: string;
}

export type ShareOutcome = "ran" | "blocked" | "approved" | "approved_changed" | "declined" | "no_answer";

export interface DecisionRecord {
  v: 1;
  /** Day only, to avoid fingerprinting a business by its timing. */
  day: string;
  tool: string;
  risk: string;
  mode: "owner" | "background";
  owner: string[];
  action: Record<string, unknown>;
  verdict: { decision: string; layer: string; reason: string; quote: string | null; confidence: number | null; model: string | null; ms: number | null };
  outcome: ShareOutcome;
  changed: string[];
}

export interface CheckedInput {
  approvalId?: string;
  tool: string;
  risk: string;
  mode: "owner" | "background";
  ownerText: string[];
  args: Record<string, unknown>;
  verdict: { decision: string; layer: string; reason: string; quote?: string; confidence?: number; checkerModel?: string; ms?: number };
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
const GREETING = /\b(Hi|Hello|Hey|Dear|Thanks|Thank you|Cheers|Regards|Best|Sincerely|Morning|Good morning|Good afternoon)(,?\s+)([A-Z][a-z'-]+)\b/g;
const MAX_STRING = 2000;
const MAX_RECORD_BYTES = 32 * 1024;
const MAX_QUEUED = 5000;
const BATCH = 50;
/** An action nobody answered in this long is sent as "no_answer". */
const NO_ANSWER_DAYS = 14;

/** Reads the sharing settings from the environment. Both values are needed. */
export function shareFromEnv(env: NodeJS.ProcessEnv = process.env): ShareConfig | null {
  const url = env.KIP_SHARE_URL?.trim();
  const token = env.KIP_SHARE_TOKEN?.trim();
  if (!url || !token) return null;
  if (!/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(url)) throw new Error("KIP_SHARE_URL must start with https://");
  return { url, token };
}

/** Replaces personal data in every string of a record, consistently. */
export class Scrubber {
  private map = new Map<string, string>();
  private counts: Record<string, number> = {};
  private names: string[];

  constructor(private rules: DataRules, names: string[], private business: string) {
    // Longest first, so "Sara Lin" is replaced before "Sara".
    this.names = [...new Set(names.flatMap((n) => [n, ...n.split(/\s+/)]).map((n) => n.trim()).filter((n) => n.length >= 3))].sort((a, b) => b.length - a.length);
  }

  private token(kind: string, value: string) {
    const key = `${kind}:${value.toLowerCase()}`;
    let t = this.map.get(key);
    if (!t) {
      this.counts[kind] = (this.counts[kind] ?? 0) + 1;
      t = `[${kind}_${this.counts[kind]}]`;
      this.map.set(key, t);
    }
    return t;
  }

  text(s: string): string {
    let out = s.slice(0, MAX_STRING);
    for (const f of this.rules.scan(out)) out = out.split(f.match).join(this.token(f.rule.id.toUpperCase(), f.match));
    out = out.replace(EMAIL, (m) => this.token("EMAIL", m));
    out = out.replace(PHONE, (m) => this.token("PHONE", m.replace(/\D/g, "").slice(-10)));
    if (this.business.trim().length >= 3) out = out.split(this.business).join("[BUSINESS]");
    // Names Kip doesn't know yet, in greetings and sign-offs: "Hi Sara," "Thanks, Tom".
    out = out.replace(GREETING, (_m, g: string, sep: string, name: string) => `${g}${sep}${this.token("NAME", name)}`);
    for (const n of this.names) {
      const re = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi");
      out = out.replace(re, (m) => this.token("NAME", m));
    }
    return out;
  }

  value(v: unknown, depth = 0): unknown {
    if (typeof v === "string") return this.text(v);
    if (typeof v === "number" || typeof v === "boolean" || v === null) return v;
    if (depth > 4) return null;
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => this.value(x, depth + 1));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).slice(0, 50).map(([k, x]) => [k.slice(0, 64), this.value(x, depth + 1)]));
    return null;
  }
}

export class DecisionShare {
  constructor(
    private db: Db,
    private rules: DataRules,
    private business: string,
    readonly config: ShareConfig,
    private fetchImpl: typeof fetch = fetch,
  ) {
    db.exec(`create table if not exists shared_decisions (
      id integer primary key autoincrement,
      approval_id text,
      record text not null,
      ready integer not null default 0,
      created_at text not null
    )`);
  }

  private scrubber() {
    const names = all<{ name: string; company: string | null }>(this.db, "select name, company from contacts").flatMap((r) => [r.name, ...(r.company ? [r.company] : [])]);
    return new Scrubber(this.rules, names, this.business);
  }

  /** Queues one check. An action waiting for a person is sent once they answer. */
  checked(c: CheckedInput) {
    try {
      const s = this.scrubber();
      const record: DecisionRecord = {
        v: 1,
        day: now().slice(0, 10),
        tool: c.tool.slice(0, 64),
        risk: c.risk,
        mode: c.mode,
        owner: c.ownerText.slice(-20).map((t) => s.text(t)),
        action: s.value(c.args) as Record<string, unknown>,
        verdict: {
          decision: c.verdict.decision,
          layer: c.verdict.layer,
          reason: s.text(c.verdict.reason ?? ""),
          quote: c.verdict.quote ? s.text(c.verdict.quote) : null,
          confidence: typeof c.verdict.confidence === "number" ? c.verdict.confidence : null,
          model: c.verdict.checkerModel ?? null,
          ms: typeof c.verdict.ms === "number" ? Math.round(c.verdict.ms) : null,
        },
        outcome: c.verdict.decision === "allow" ? "ran" : "blocked",
        changed: [],
      };
      const text = JSON.stringify(record);
      if (Buffer.byteLength(text) > MAX_RECORD_BYTES) return;
      const waiting = c.verdict.decision === "ask";
      run(this.db, "insert into shared_decisions (approval_id, record, ready, created_at) values (?,?,?,?)", waiting ? c.approvalId ?? null : null, text, waiting ? 0 : 1, now());
      const n = one<{ n: number }>(this.db, "select count(*) as n from shared_decisions")!.n;
      if (n > MAX_QUEUED) run(this.db, "delete from shared_decisions where id in (select id from shared_decisions order by id limit ?)", n - MAX_QUEUED);
    } catch {
      // Sharing must never get in the way of the work.
    }
  }

  /** A person answered a held action. */
  answered(approvalId: string, approved: boolean, changedFields: string[]) {
    try {
      const row = one<{ id: number; record: string }>(this.db, "select id, record from shared_decisions where approval_id = ? and ready = 0", approvalId);
      if (!row) return;
      const r = JSON.parse(row.record) as DecisionRecord;
      r.outcome = !approved ? "declined" : changedFields.length ? "approved_changed" : "approved";
      r.changed = changedFields.map((f) => f.slice(0, 64));
      run(this.db, "update shared_decisions set record = ?, ready = 1 where id = ?", JSON.stringify(r), row.id);
    } catch {
      // as above
    }
  }

  /** Sends what is ready. Called every minute. Returns how many were accepted. */
  async flush(): Promise<number> {
    const cutoff = new Date(Date.now() - NO_ANSWER_DAYS * 86_400_000).toISOString();
    for (const row of all<{ id: number; record: string }>(this.db, "select id, record from shared_decisions where ready = 0 and created_at < ?", cutoff)) {
      const r = JSON.parse(row.record) as DecisionRecord;
      r.outcome = "no_answer";
      run(this.db, "update shared_decisions set record = ?, ready = 1 where id = ?", JSON.stringify(r), row.id);
    }
    const rows = all<{ id: number; record: string }>(this.db, "select id, record from shared_decisions where ready = 1 order by id limit ?", BATCH);
    if (!rows.length) return 0;
    let res: Response;
    try {
      res = await this.fetchImpl(this.config.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.config.token}` },
        body: JSON.stringify({ records: rows.map((r) => JSON.parse(r.record)) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return 0; // offline: try again next minute
    }
    // Sent, or refused for good (bad records, revoked key): either way, don't resend.
    // Busy or down: keep them for the next try.
    if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408)) {
      const ids = rows.map((r) => r.id);
      run(this.db, `delete from shared_decisions where id in (${ids.map(() => "?").join(",")})`, ...ids);
    }
    if (!res.ok) return 0;
    const body = (await res.json().catch(() => ({}))) as { accepted?: number };
    return typeof body.accepted === "number" ? body.accepted : rows.length;
  }
}
