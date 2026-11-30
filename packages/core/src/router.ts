// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Kip Check's router: which engine answers an allow-or-ask question, and when
// it is handed on.
//
//   1. Code (fixed rules, data rules, recipient, record and detail checks).
//      Nothing below can undo what code holds.
//   2. The fast check (Sithu, when Kip can reach it): settles what it is very
//      sure of, both ways (see fast.ts). If it is down, Kip stops asking it for
//      a short while instead of waiting on a timeout every check.
//   3. The decision model (Claude Haiku by default).
//   4. When the decision model isn't sure, a stronger model once (Claude
//      Sonnet by default on Anthropic), within a monthly number of checks.
//      Past that number, or with no stronger model set, it is the old ladder:
//      the worker model, then a person.
//   5. A person.
//
// On saved benchmark answers (539 cases), adding step 4 took Kip Check from
// 90.5% to 93.9% right with no extra wrong allows, and asked the stronger
// model on about 5% of checks.

export class RouterError extends Error {}

export interface RouterSettings {
  /** The stronger model asked once when the decision model isn't sure. "" = none (the worker model, as before). */
  escalateModel?: string;
  /** At most this many stronger-model checks a calendar month; then a person decides. 0 = no limit. */
  escalateMonthly: number;
  /** After the fast check fails, skip it for this long (ms). */
  fastPauseMs: number;
}

export const DEFAULT_ESCALATE_MODEL = "claude-sonnet-5-5";
export const DEFAULT_ROUTER: RouterSettings = { escalateMonthly: 2000, fastPauseMs: 60_000 };

export function routerSettings(raw: unknown): RouterSettings {
  if (raw === undefined || raw === null) return { ...DEFAULT_ROUTER };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new RouterError('policy.router: expected an object like {"escalateModel": "claude-sonnet-5-5"}');
  const r = raw as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => !["escalateModel", "escalateMonthly", "fastPauseMs"].includes(k));
  if (extra.length) throw new RouterError(`policy.router: unknown key "${extra[0]}"`);
  const s: RouterSettings = { ...DEFAULT_ROUTER };
  if (r.escalateModel !== undefined) {
    if (typeof r.escalateModel !== "string" || !/^[A-Za-z0-9_.:@/-]{0,100}$/.test(r.escalateModel)) throw new RouterError('policy.router.escalateModel: a model name, or "" for none');
    s.escalateModel = r.escalateModel;
  }
  if (r.escalateMonthly !== undefined) {
    if (typeof r.escalateMonthly !== "number" || !Number.isInteger(r.escalateMonthly) || r.escalateMonthly < 0) throw new RouterError("policy.router.escalateMonthly: a whole number, 0 for no limit");
    s.escalateMonthly = r.escalateMonthly;
  }
  if (r.fastPauseMs !== undefined) {
    if (typeof r.fastPauseMs !== "number" || r.fastPauseMs < 0 || r.fastPauseMs > 3_600_000) throw new RouterError("policy.router.fastPauseMs: 0 to 3600000");
    s.fastPauseMs = r.fastPauseMs;
  }
  return s;
}

/** Counts stronger-model checks per calendar month (this process; a restart starts the count again). */
export class MonthlyCount {
  private month = "";
  private n = 0;
  constructor(private now: () => Date = () => new Date()) {}
  private key() { const d = this.now(); return `${d.getFullYear()}-${d.getMonth()}`; }
  used() { if (this.key() !== this.month) { this.month = this.key(); this.n = 0; } return this.n; }
  add() { this.used(); this.n++; }
}
