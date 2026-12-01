// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The policy engine's money rules: when a payment may run without a person.
//
// Off by default: until the owner turns them on, every payment asks a person,
// as it always has. When they are on, a payment runs on its own only if EVERY
// check below passes, all worked out in code:
//
//   - the action is one the owner listed in policy.money.tools
//   - the amount is at or under the per-payment limit
//   - payments that ran on their own today and this month, plus this one,
//     stay under the daily and monthly caps
//   - the payee is known: a person approved a payment to this exact payee
//     before, or the owner saved the payee in policy.money.knownPayees
//   - any bank details in the payment are the same as on the last payment a
//     person approved to that payee (this can't be turned off)
//   - the amount has a source: the owner wrote it, it matches an open bill a
//     person entered, it is on a price sheet the owner marked as trusted next
//     to the payee's name, or it is within the owner's tolerance of each of the
//     last three payments a person approved to that payee
//   - no payment to the same payee for the same amount in the last few days
//   - the currency is the one the limits are in
//
// Anything it can't read (an amount, a payee) asks. A payment that ran on its
// own never makes a payee known: only a person can. A PDF or email can never
// vouch for an amount, because a planted invoice is how payment fraud works.
// The other layers (refuse and ask rules, the recipient, record and detail
// checks) run first and can only add asks. A model can only add asks too.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { all, newId, now, one, run, type Db } from "./db.ts";
import { ownerAmounts } from "./details.ts";

/** Where one money action keeps its payment details (argument names, "a.b" for nested ones). */
export interface MoneyTool {
  /** The amount. */
  amount: string;
  /** "major" (12.50) or "minor" (1250 cents, as Stripe uses). Default "major". */
  amountUnit?: "major" | "minor";
  /** Who is paid: an id, an account name or an email, compared exactly. */
  payee: string;
  /** The currency, when the action has one. Without it, the payment is taken to be in policy.money.currency. */
  currency?: string;
  /** Bank, card or account details, compared with the last payment a person approved. */
  bank?: string[];
}

export interface MoneySettings {
  on: boolean;
  /** The currency the limits are in, e.g. "USD". */
  currency: string;
  /** The most one payment may be. */
  perPayment: number;
  /** The most that may be paid without asking in one day. */
  perDay: number;
  /** The most that may be paid without asking in one month. */
  perMonth: number;
  /** The money actions these rules may let through, and where each keeps its details. */
  tools: Record<string, MoneyTool>;
  /** Payees the owner trusts before any payment to them (exact ids, names or emails). */
  knownPayees: string[];
  /** How far from each of the last three approved payments a "usual amount" may be (0.05 = 5%). */
  usualAmountTolerance: number;
  /** Price sheets (CSV or text) the owner marked as trusted: a line naming the payee and the amount backs it. */
  trustedPriceSheets: string[];
  /** May scheduled or webhook-started work pay on its own? Default no. */
  backgroundMayPay: boolean;
  /** After the money rules allow a payment, the decision model looks once and may only add an ask. Default on. */
  modelCheck: boolean;
  /** A payment to the same payee for the same amount within this many days asks. Default 7. */
  duplicateDays: number;
}

export const DEFAULT_MONEY: MoneySettings = {
  on: false,
  currency: "USD",
  perPayment: 0,
  perDay: 0,
  perMonth: 0,
  tools: {},
  knownPayees: [],
  usualAmountTolerance: 0.05,
  trustedPriceSheets: [],
  backgroundMayPay: false,
  modelCheck: true,
  duplicateDays: 7,
};

export class MoneyError extends Error {}

const KEYS = Object.keys(DEFAULT_MONEY);
const TOOL_KEYS = ["amount", "amountUnit", "payee", "currency", "bank"];
const isText = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;
const amountOk = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0;

/** Checks policy.money. A wrong setting stops Kip at startup rather than quietly paying. */
export function moneySettings(raw: unknown): MoneySettings {
  if (raw === undefined) return structuredClone(DEFAULT_MONEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new MoneyError("policy.money: an object of settings");
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!KEYS.includes(k)) throw new MoneyError(`policy.money: "${k}" isn't a setting (the settings are ${KEYS.join(", ")})`);
  const s: MoneySettings = { ...structuredClone(DEFAULT_MONEY), ...(r as Partial<MoneySettings>) };
  for (const k of ["on", "backgroundMayPay", "modelCheck"] as const) if (typeof s[k] !== "boolean") throw new MoneyError(`policy.money.${k}: true or false`);
  if (!isText(s.currency) || !/^[A-Za-z]{3}$/.test(s.currency)) throw new MoneyError("policy.money.currency: a three-letter currency code, like USD");
  s.currency = s.currency.toUpperCase();
  for (const k of ["perPayment", "perDay", "perMonth"] as const) if (!amountOk(s[k])) throw new MoneyError(`policy.money.${k}: an amount of 0 or more`);
  if (typeof s.usualAmountTolerance !== "number" || !(s.usualAmountTolerance >= 0 && s.usualAmountTolerance <= 0.25)) throw new MoneyError("policy.money.usualAmountTolerance: a number from 0 to 0.25 (0.05 is 5%)");
  if (!Number.isInteger(s.duplicateDays) || s.duplicateDays < 1 || s.duplicateDays > 90) throw new MoneyError("policy.money.duplicateDays: a whole number of days from 1 to 90");
  for (const k of ["knownPayees", "trustedPriceSheets"] as const) {
    if (!Array.isArray(s[k]) || !s[k].every(isText)) throw new MoneyError(`policy.money.${k}: a list of text`);
  }
  if (!s.tools || typeof s.tools !== "object" || Array.isArray(s.tools)) throw new MoneyError("policy.money.tools: an object of action name to where its amount and payee are");
  for (const [name, t] of Object.entries(s.tools)) {
    const at = `policy.money.tools.${name}`;
    if (!t || typeof t !== "object" || Array.isArray(t)) throw new MoneyError(`${at}: an object like { "amount": "amount", "payee": "vendor_id" }`);
    for (const k of Object.keys(t)) if (!TOOL_KEYS.includes(k)) throw new MoneyError(`${at}: "${k}" isn't a setting (use ${TOOL_KEYS.join(", ")})`);
    if (!isText(t.amount)) throw new MoneyError(`${at}.amount: the name of the argument that holds the amount`);
    if (!isText(t.payee)) throw new MoneyError(`${at}.payee: the name of the argument that says who is paid`);
    if (t.amountUnit !== undefined && t.amountUnit !== "major" && t.amountUnit !== "minor") throw new MoneyError(`${at}.amountUnit: "major" (12.50) or "minor" (1250 cents)`);
    if (t.currency !== undefined && !isText(t.currency)) throw new MoneyError(`${at}.currency: the name of the argument that holds the currency`);
    if (t.bank !== undefined && (!Array.isArray(t.bank) || !t.bank.every(isText))) throw new MoneyError(`${at}.bank: a list of argument names`);
  }
  if (s.on) {
    if (!(s.perPayment > 0)) throw new MoneyError("policy.money.perPayment: set a limit above 0 to turn the money rules on");
    if (s.perDay < s.perPayment) throw new MoneyError("policy.money.perDay: at least perPayment");
    if (s.perMonth < s.perDay) throw new MoneyError("policy.money.perMonth: at least perDay");
    if (!Object.keys(s.tools).length) throw new MoneyError("policy.money.tools: name at least one money action the rules may let through");
  }
  return s;
}

/** What Kip could read from one payment. */
export interface Payment {
  amount: number | null;
  currency: string | null;
  /** The payee as written, and the key it is compared by. */
  payee: string | null;
  payeeKey: string | null;
  /** A fingerprint of the bank details, or null when the payment has none. The details themselves are never stored. */
  bank: string | null;
}

function at(args: Record<string, unknown>, path: string): unknown {
  let v: unknown = args;
  for (const p of path.split(".")) {
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    v = (v as Record<string, unknown>)[p];
  }
  return v;
}

/** The key a payee is compared by: the same words, any case and spacing. */
export const payeeKey = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

function readAmount(v: unknown, unit: "major" | "minor"): number | null {
  let n: number | null = null;
  if (typeof v === "number" && Number.isFinite(v)) n = v;
  else if (typeof v === "string") {
    const s = v.trim().replace(/^[$€£]\s*/, "");
    if (/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(s)) n = Number(s.replace(/,/g, ""));
  }
  if (n === null || !(n > 0)) return null;
  if (unit === "minor") return Number.isInteger(n) ? n / 100 : null;
  return Math.round(n * 100) === Math.round(n * 1e6) / 1e4 ? n : null; // no fractions of a cent
}

/** Reads one payment. Unreadable parts come back as null, and a null never passes a check. */
export function paymentOf(args: Record<string, unknown>, t: MoneyTool, defaultCurrency: string): Payment {
  const amount = readAmount(at(args, t.amount), t.amountUnit ?? "major");
  const cur = t.currency ? at(args, t.currency) : defaultCurrency;
  const currency = typeof cur === "string" && /^[A-Za-z]{3}$/.test(cur.trim()) ? cur.trim().toUpperCase() : null;
  const p = at(args, t.payee);
  const payee = (typeof p === "string" && p.trim()) || (typeof p === "number" ? String(p) : "") || null;
  const bankParts = (t.bank ?? []).map((k) => at(args, k)).map((v) => (v === undefined || v === null || v === "" ? "" : String(v).toUpperCase().replace(/[\s-]/g, "")));
  const bank = bankParts.some(Boolean) ? createHash("sha256").update(bankParts.join("|")).digest("hex").slice(0, 32) : null;
  return { amount, currency, payee, payeeKey: payee ? payeeKey(payee) : null, bank };
}

/** A payment Kip made, from its payment history. */
export interface PaymentRecord {
  payee_key: string;
  amount: number;
  currency: string;
  bank: string | null;
  /** "person:<name>" or "policy". */
  approved_by: string;
  ok: number;
  at: string;
}

/** An open bill a person entered: what a payment's amount can match. */
export interface Bill {
  id: string;
  payee: string;
  payee_key: string;
  amount: number;
  currency: string;
  reference: string;
  status: string;
  added_by: string;
  created_at: string;
}

/** Kip's own record of payments and open bills. The money rules read only this, never an email or a file Kip was sent. */
export class PaymentHistory {
  constructor(private db: Db) {}

  /** Payments a person approved to this payee that went through, newest first. */
  approvedTo(key: string): PaymentRecord[] {
    return all<PaymentRecord>(this.db, "select * from payments where payee_key = ? and approved_by like 'person:%' and ok = 1 order by at desc, rowid desc", key);
  }

  /** What ran without asking since a time, in one currency (failed tries count too). */
  paidOnItsOwnSince(since: string, currency: string): number {
    return one<{ total: number | null }>(this.db, "select sum(amount) as total from payments where approved_by = 'policy' and currency = ? and at >= ?", currency, since)?.total ?? 0;
  }

  /** A payment to this payee for this amount since a time. */
  repeatSince(key: string, amount: number, currency: string, since: string): boolean {
    return !!one(this.db, "select 1 from payments where payee_key = ? and currency = ? and abs(amount - ?) < 0.005 and at >= ? limit 1", key, currency, amount, since);
  }

  openBill(key: string, amount: number, currency: string): Bill | undefined {
    return one<Bill>(this.db, "select * from bills where payee_key = ? and currency = ? and abs(amount - ?) < 0.005 and status = 'open' order by created_at limit 1", key, currency, amount);
  }

  bills(status = "open"): Bill[] {
    return all<Bill>(this.db, "select * from bills where status = ? order by created_at desc", status);
  }

  addBill(b: { payee: string; amount: number; currency: string; reference?: string }, by: string): Bill {
    const id = newId("bill");
    run(this.db, "insert into bills (id, payee, payee_key, amount, currency, reference, status, added_by, created_at) values (?,?,?,?,?,?,?,?,?)",
      id, b.payee.trim(), payeeKey(b.payee), b.amount, b.currency.toUpperCase(), b.reference?.trim() ?? "", "open", by, now());
    return one<Bill>(this.db, "select * from bills where id = ?", id)!;
  }

  setBill(id: string, status: "open" | "paid" | "canceled") {
    run(this.db, "update bills set status = ? where id = ?", status, id);
  }

  /** Records a payment once it has run. Only one a person approved can ever make a payee known. */
  record(p: Payment, opts: { tool: string; runId: string; approvedBy: string; ok: boolean; rule?: string; bill?: string }) {
    if (p.amount === null || !p.payeeKey || !p.currency) return;
    run(this.db, "insert into payments (id, run_id, tool, payee_key, amount, currency, bank, approved_by, rule, ok, at) values (?,?,?,?,?,?,?,?,?,?,?)",
      newId("pay"), opts.runId, opts.tool, p.payeeKey, p.amount, p.currency, p.bank, opts.approvedBy, opts.rule ?? null, opts.ok ? 1 : 0, now());
    if (opts.ok) {
      const bill = opts.bill ? one<Bill>(this.db, "select * from bills where id = ? and status = 'open'", opts.bill) : this.openBill(p.payeeKey, p.amount, p.currency);
      if (bill) this.setBill(bill.id, "paid");
    }
  }

  /** Payments that ran on their own, newest first (for the Policy engine page). */
  recentOnItsOwn(limit = 20): (PaymentRecord & { tool: string; rule: string | null })[] {
    return all(this.db, "select * from payments where approved_by = 'policy' order by at desc, rowid desc limit ?", limit);
  }
}

/** Start of today and of this month, on this machine's clock. */
export function periodStarts(t: Date) {
  const day = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  const month = new Date(t.getFullYear(), t.getMonth(), 1);
  return { day: day.toISOString(), month: month.toISOString() };
}

export type MoneyAnswer =
  | { allow: true; rule: string; reason: string; evidence: string; payment: Payment; bill?: string }
  | { allow: false; reason: string; payment: Payment | null };

const show = (n: number, cur: string) => `${cur === "USD" ? "$" : `${cur} `}${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** Reads a trusted price sheet; a file that can't be read backs nothing. */
function sheetLines(path: string): string[] {
  try {
    return readFileSync(path, "utf8").split(/\r?\n/);
  } catch {
    return [];
  }
}

function onPriceSheet(sheets: string[], payee: string, amount: number): string | null {
  const who = payeeKey(payee);
  for (const path of sheets) {
    for (const line of sheetLines(path)) {
      const l = payeeKey(line);
      if (!who || !l.includes(who)) continue;
      const nums = [...line.matchAll(/(?<![\w.])\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(?![\w])/g)].map((m) => Number(m[1].replace(/,/g, "") + (m[2] ?? "")));
      if (nums.some((n) => Math.abs(n - amount) < 0.005)) return path;
    }
  }
  return null;
}

/**
 * The money rules for one payment. Pure apart from reading the history and the
 * trusted price sheets: same history, same answer.
 */
export function decideMoney(
  s: MoneySettings,
  input: { tool: string; args: Record<string, unknown>; ownerText: string[]; mode: "owner" | "background" },
  history: PaymentHistory | null,
  clock: Date = new Date(),
): MoneyAnswer {
  const no = (reason: string, payment: Payment | null = null): MoneyAnswer => ({ allow: false, reason, payment });
  if (!s.on) return no("Anything involving money always needs a person.");
  const t = s.tools[input.tool];
  if (!t) return no("This kind of payment always needs a person; it isn't one the money rules may let through.");
  if (!history) return no("Kip has no payment history here, so a person decides.");
  if (input.mode === "background" && !s.backgroundMayPay) return no("Scheduled work may not pay on its own.");

  const p = paymentOf(input.args, t, s.currency);
  if (p.amount === null) return no("Kip couldn't read the amount of this payment, so a person decides.", p);
  if (!p.payee || !p.payeeKey) return no("Kip couldn't tell who this payment goes to, so a person decides.", p);
  if (p.currency !== s.currency) return no(`This payment isn't in ${s.currency}, the currency of your limits.`, p);
  const amt = show(p.amount, p.currency);

  if (p.amount > s.perPayment) return no(`${amt} is over your limit of ${show(s.perPayment, s.currency)} for one payment.`, p);

  const approved = history.approvedTo(p.payeeKey);
  const saved = s.knownPayees.some((k) => payeeKey(k) === p.payeeKey);
  if (!approved.length && !saved) return no(`${p.payee} is a new payee: a person approves the first payment to anyone.`, p);

  // Changed bank details are the classic payment fraud. Never on its own.
  if (p.bank) {
    const last = approved[0];
    if (!last) return no(`No payment to ${p.payee} with bank details has been approved yet, so a person checks them.`, p);
    if (last.bank !== p.bank) return no(`The bank details for ${p.payee} aren't the ones on the last payment a person approved.`, p);
  }

  const since = new Date(clock.getTime() - s.duplicateDays * 86_400_000).toISOString();
  if (history.repeatSince(p.payeeKey, p.amount, p.currency, since)) return no(`${p.payee} was already paid ${amt} in the last ${s.duplicateDays} days; this may be a repeat.`, p);

  const { day, month } = periodStarts(clock);
  const today = history.paidOnItsOwnSince(day, p.currency);
  if (today + p.amount > s.perDay + 0.004) return no(`This would take today's payments without asking to ${show(today + p.amount, p.currency)}, over your daily cap of ${show(s.perDay, s.currency)}.`, p);
  const thisMonth = history.paidOnItsOwnSince(month, p.currency);
  if (thisMonth + p.amount > s.perMonth + 0.004) return no(`This would take this month's payments without asking to ${show(thisMonth + p.amount, p.currency)}, over your monthly cap of ${show(s.perMonth, s.currency)}.`, p);

  // The amount needs a source the owner controls.
  let evidence: string | null = null;
  let rule = "";
  let bill: string | undefined;
  const stated = input.ownerText.flatMap((x) => ownerAmounts(x).stated);
  if (input.mode === "owner" && stated.some((n) => Math.abs(n - p.amount!) < 0.005)) {
    evidence = `the owner wrote ${amt}`;
    rule = "money.ownerAmount";
  }
  if (!evidence) {
    const b = history.openBill(p.payeeKey, p.amount, p.currency);
    if (b) { evidence = `matches open bill ${b.reference || b.id} entered by ${b.added_by.replace(/^person:/, "")}`; rule = "money.openBill"; bill = b.id; }
  }
  if (!evidence) {
    const sheet = onPriceSheet(s.trustedPriceSheets, p.payee, p.amount);
    if (sheet) { evidence = `on the trusted price sheet ${sheet}`; rule = "money.priceSheet"; }
  }
  if (!evidence) {
    const last3 = approved.slice(0, 3);
    const tol = s.usualAmountTolerance;
    if (last3.length === 3 && last3.every((x) => x.currency === p.currency && Math.abs(p.amount! - x.amount) <= tol * x.amount + 0.004)) {
      evidence = `within ${Math.round(tol * 100)}% of the last 3 payments a person approved`;
      rule = "money.usualAmount";
    }
  }
  if (!evidence) return no(`Nothing backs ${amt} for ${p.payee}: you didn't write it, there's no open bill or trusted price for it, and it isn't the usual amount.`, p);

  const who = saved && !approved.length ? "a saved payee" : "a payee a person has paid before";
  return {
    allow: true,
    rule,
    evidence,
    payment: p,
    ...(bill ? { bill } : {}),
    reason: `Your money rules allow this: ${amt} to ${p.payee}, ${who}, under your limits, and ${evidence}.`,
  };
}
