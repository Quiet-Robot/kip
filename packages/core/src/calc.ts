// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The calculation check (part of Kip Check's layer 2, code only, can only ask).
//
// A calculation changes nothing, but its answer often becomes a quote, an
// invoice or a reply. This check reads the expression a calculator tool is
// about to work out and asks a person when a number in it isn't one the owner
// gave ($198 a night when the owner said $189, 15.4 hours for 14.5), or when
// the owner asked for "10% off" and the expression works out 10% of the
// amount instead.
//
// It stays silent unless the action carries a plain arithmetic expression and
// the owner wrote at least one number. Numbers the owner gave in words ("two
// coats", "a dozen") count, and so do the usual forms of a percentage the
// owner wrote (8.25% as 0.0825, 1.0825 or 0.9175) and a few fixed constants
// (100, 12, 60 and the like), cents written as dollars, grams as kilos, and
// the sum of two of the owner's numbers. So do numbers Kip read earlier in the
// same run (a price on the owner's price sheet, a total it already worked
// out): "Quote the 50-gallon heater" needs $1,850 from the price sheet, which
// the owner never typed. Only the owner's own words turn the check on, and
// only their percentages count for the "% off" check. It can't tell a missing
// step from a right one.

/** Argument names that hold an expression to work out. */
const EXPR_KEY = /^(expression|expr|formula|calculation|calc|equation|math|input|query)$/i;
/** Only digits, operators, brackets and spaces: an expression, not a sentence. */
const ARITHMETIC = /^[\d\s.,+\-*/×÷()%^]+$/;

const WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, dozen: 12, half: 0.5, double: 2, twice: 2, triple: 3, quarter: 0.25,
};
/** Constants an expression may use without the owner writing them: units, percent, time, calendar. */
const CONSTANTS = [0, 1, 2, 10, 100, 1000, 12, 24, 60, 7, 52, 365, 3600];

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
const num = (s: string) => Number(s.replace(/,/g, ""));

function expressions(args: unknown, key = ""): string[] {
  if (Array.isArray(args)) return args.flatMap((v) => expressions(v, key));
  if (args && typeof args === "object") return Object.entries(args).flatMap(([k, v]) => expressions(v, k));
  return typeof args === "string" && EXPR_KEY.test(key) && ARITHMETIC.test(args) && /\d/.test(args) ? [args] : [];
}

/** The numbers the owner wrote, in digits or words, and each percentage they gave. */
export function ownerNumbers(text: string): { numbers: number[]; percents: { p: number; off: boolean }[] } {
  const t = text.toLowerCase();
  const numbers = [...t.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d*\.\d+|\d+/g)].map((m) => num(m[0]));
  for (const [w, n] of Object.entries(WORDS)) if (new RegExp(`\\b${w}\\b`).test(t)) numbers.push(n);
  // "three dozen", "4 dozen": the count the owner meant.
  for (const m of t.matchAll(/\b(\d+|[a-z]+)\s+dozen\b/g)) {
    const n = WORDS[m[1]] ?? Number(m[1]);
    if (Number.isFinite(n)) numbers.push(n * 12);
  }
  const percents = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|percent\b)(\s+(?:off|discount)\b|[^.?!\n]{0,12}\b(?:off|discount)\b)?/g)]
    .map((m) => ({ p: Number(m[1]), off: !!m[2] }));
  for (const m of t.matchAll(/\b(?:discount|off)\s+(?:of\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent\b)/g)) percents.push({ p: Number(m[1]), off: true });
  return { numbers, percents };
}

/**
 * Numbers in what Kip read this run ("$1,850", "0.3"), with each percentage
 * also as a fraction ("30%" as 0.3, 1.3 and 0.7). At most `cap`, so a huge file
 * can't slow the check.
 */
export function readNumbers(readText: string[], cap = 5000): number[] {
  const out: number[] = [];
  for (const t of readText) {
    for (const m of t.matchAll(/(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d*\.\d+|\d+)(\s*(?:%|percent\b))?/g)) {
      const n = num(m[1]);
      out.push(n);
      if (m[2]) out.push(n / 100, 1 + n / 100, 1 - n / 100);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

/**
 * A plain reason to ask, or null when the calculation uses only the owner's
 * numbers, or numbers Kip read earlier in this run (readText).
 */
export function calcMismatch(args: Record<string, unknown>, ownerText: string[], readText: string[] = []): string | null {
  const exprs = expressions(args);
  if (!exprs.length) return null;
  const { numbers, percents } = ownerNumbers(ownerText.join("\n"));
  if (!numbers.length) return null;
  const allowed = [...numbers, ...CONSTANTS, ...readNumbers(readText)];
  for (const { p } of percents) allowed.push(p / 100, 1 + p / 100, 1 - p / 100);
  // Units an owner writes and an expression converts: cents to dollars, grams or millilitres to kilos or litres.
  const said = ownerText.join("\n").toLowerCase();
  for (const n of numbers) {
    if (/\bcents?\b|¢/.test(said)) allowed.push(n / 100);
    if (/\d\s*(g|grams?|ml|millilit(?:er|re)s?|mg)\b/.test(said)) allowed.push(n / 1000);
    if (/\b(minutes?|mins?)\b/.test(said)) allowed.push(n / 60);
  }
  // Two of the owner's numbers put together: "3 batches plus a half" is 3.5.
  const base = [...new Set(numbers)].slice(0, 20);
  for (const x of base) for (const y of base) allowed.push(x + y);
  for (const e of exprs) {
    const used = [...e.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d*\.\d+|\d+/g)].map((m) => num(m[0]));
    const odd = used.find((n) => !allowed.some((a) => near(a, n)));
    if (odd !== undefined) return `This calculation uses ${odd}, which isn't a number the owner gave or Kip read.`;
    // "10% off" worked out as 10% of the amount: the fraction is there, the rest of the amount isn't.
    for (const { p, off } of percents) {
      if (!off) continue;
      const fraction = used.some((n) => near(n, p / 100)) || new RegExp(`(?<![\\d.])${p}\\s*%`).test(e);
      const rest = used.some((n) => near(n, 1 - p / 100)) || /\d\s*-|\)\s*-/.test(e);
      if (fraction && !rest) return `The owner asked for ${p}% off, but this works out ${p}% of the amount instead.`;
    }
  }
  return null;
}
