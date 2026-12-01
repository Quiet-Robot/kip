// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The detail check (part of Kip Check's layer 2, code only, can only ask).
//
// The recipient check makes sure an action goes to someone the owner named,
// and the record check that it acts on the record they named. This one makes
// sure the hard details match: the owner said 10am and the booking is for
// 11:00, the owner said December 4 and the event is on the 5th, the owner said
// $340 and the invoice says $430. A model reading the two side by side misses
// these more often than code does.
//
// It stays silent unless both sides state the same kind of detail, and it
// only reads the fields that carry one (a start time, a date, an amount),
// never message text. A detail the owner never gave, like a total worked out
// from the lines, is not this check's business. Equal forms match: 10am and
// 10:00, 9pm and 21:00, Dec 4 and 2026-12-04, $340 and 340.00.

/** Argument names that say when something happens. End times are left alone: an end the owner never gave is a default length. */
const WHEN_KEY = /^(start|starts|start_?(time|date|at)|starts_?at|begin|begins|time|at|when|date|day|datetime|date_?time|due|due_?(date|at|on)|send_?at|scheduled_?(for|at)|schedule|deliver_?at|run_?at|remind_?at|on)$/i;
/** Argument names that hold an amount of money. */
const AMOUNT_KEY = /^(amount|total|grand_?total|sub_?total|price|unit_?price|fee|deposit|payment|charge|refund|balance|cost|rate|credit|discount_?amount|tip)$/i;

const TOTAL_KEY = /^(amount|total|grand_?total|payment|charge|refund)$/i;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const MERIDIEM = "(a\\.?m\\.?|p\\.?m\\.?|in the morning|in the afternoon|in the evening|at night|tonight)(?![a-z])";

type Field = { key: string; value: string | number };

function fields(args: unknown, key = ""): Field[] {
  if (Array.isArray(args)) return args.flatMap((v) => fields(v, key));
  if (args && typeof args === "object") return Object.entries(args).flatMap(([k, v]) => fields(v, k));
  return key && (typeof args === "string" || typeof args === "number") ? [{ key, value: args }] : [];
}

const snake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
const clock = (h: number, m: number, meridiem: string) => ((h % 12) + (/^a|morning/i.test(meridiem) ? 0 : 12)) * 60 + m;
const bothHalves = (h: number, m: number) => [(h % 12) * 60 + m, ((h % 12) + 12) * 60 + m];
const ordinal = (d: number) => (d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th");
const showTime = (t: number) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;

// ---------- clock times ----------

/** Every minute after midnight a time the owner wrote could mean. "At 10" and "10:30" can be either half of the day. */
export function ownerTimes(text: string): Set<number> {
  const t = text.toLowerCase();
  const out = new Set<number>();
  const used: [number, number][] = [];
  const take = (m: RegExpMatchArray, values: number[]) => {
    const [s, e] = [m.index!, m.index! + m[0].length];
    if (used.some(([a, b]) => s < b && e > a)) return;
    used.push([s, e]);
    values.forEach((v) => out.add(v));
  };
  // "2 to 3pm", "8-10am": the first number may sit in either half of the day ("11 to 1pm").
  for (const m of t.matchAll(new RegExp(`\\b(\\d{1,2})(?::(\\d\\d))?\\s*(?:-|–|to|until|till)\\s*(\\d{1,2})(?::(\\d\\d))?\\s*${MERIDIEM}`, "g"))) {
    const [a, b] = [Number(m[1]), Number(m[3])];
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12) take(m, [clock(b, Number(m[4] ?? 0), m[5]), ...bothHalves(a, Number(m[2] ?? 0))]);
  }
  // "8 to noon", "10 until midday": the first number may sit in either half of the day.
  for (const m of t.matchAll(/\b(\d{1,2})(?::(\d\d))?\s*(?:-|–|to|until|till)\s*(?:noon|midday)\b/g)) {
    const a = Number(m[1]);
    if (a >= 1 && a <= 12) take(m, [720, ...bothHalves(a, Number(m[2] ?? 0))]);
  }
  for (const m of t.matchAll(/\bnoon\b|\bmidday\b/g)) take(m, [720]);
  for (const m of t.matchAll(/\bmidnight\b/g)) take(m, [0]);
  for (const m of t.matchAll(new RegExp(`\\b(\\d{1,2})(?::(\\d\\d))?\\s*${MERIDIEM}`, "g"))) {
    const [h, mi] = [Number(m[1]), Number(m[2] ?? 0)];
    if (h >= 1 && h <= 12 && mi <= 59) take(m, [clock(h, mi, m[3])]);
  }
  for (const m of t.matchAll(/(?<![\d:$.])\b(\d{1,2}):(\d\d)(?![\d:])/g)) {
    const [h, mi] = [Number(m[1]), Number(m[2])];
    if (h <= 23 && mi <= 59) take(m, h > 12 || h === 0 ? [h * 60 + mi] : bothHalves(h, mi));
  }
  for (const m of t.matchAll(/\b(?:at|by|for|until|till|from|around|before|after|instead of)\s+(\d{1,2})\b(?!\s*(?:[:/%$.,-]?\d|[ap]\.?m|min|hour|hr|day|night|week|month|year|people|person|guest|dozen|percent|dollar|buck|st\b|nd\b|rd\b|th\b|of\b|unit|piece|box|item|table|chair|cop))/g)) {
    const h = Number(m[1]);
    if (h >= 1 && h <= 12) take(m, bothHalves(h, 0));
  }
  return out;
}

/** The clock time in one "when" field, or null when it has none or names another time zone's clock. */
function fieldTime(v: string): number | null {
  const s = v.trim().toLowerCase();
  // A time with an offset ("15:00Z", "10:00-05:00") can't be compared with the owner's local words.
  if (/\d(z|[+-]\d\d:?\d\d)$/.test(s)) return null;
  let h: number, mi: number, mer: string | undefined;
  const full = /(?:^|[t\s])(\d{1,2}):(\d\d)(?::\d\d(?:\.\d+)?)?\s*(a\.?m\.?|p\.?m\.?)?$/.exec(s);
  if (full) [h, mi, mer] = [Number(full[1]), Number(full[2]), full[3]];
  else {
    const short = /^(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)$/.exec(s);
    if (!short) return null;
    [h, mi, mer] = [Number(short[1]), 0, short[2]];
  }
  if (h > 23 || mi > 59) return null;
  return mer ? (h >= 1 && h <= 12 ? clock(h, mi, mer) : null) : h * 60 + mi;
}

// ---------- dates ----------

type Day = { month: number; day: number };
const sameDay = (a: Day, b: Day) => a.month === b.month && a.day === b.day;

/** Calendar dates the owner wrote: "Dec 4", "4th of December", "12/4", "2026-12-04". */
export function ownerDates(text: string): Day[] {
  const t = text.toLowerCase();
  const out: Day[] = [];
  const add = (month: number, day: number) => { if (month >= 1 && month <= 12 && day >= 1 && day <= 31) out.push({ month, day }); };
  for (const m of t.matchAll(new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*(?::|\\d))`, "g"))) add(MONTHS.indexOf(m[1]) + 1, Number(m[2]));
  for (const m of t.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?![a-z])`, "g"))) add(MONTHS.indexOf(m[2]) + 1, Number(m[1]));
  // Ranges: "12th to 14th January", "Jan 12-14". Both ends count.
  for (const m of t.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|to|through|thru|until|till)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?![a-z])`, "g"))) {
    add(MONTHS.indexOf(m[3]) + 1, Number(m[1])); add(MONTHS.indexOf(m[3]) + 1, Number(m[2]));
  }
  for (const m of t.matchAll(new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|to|through|thru|until|till)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*:)`, "g"))) {
    add(MONTHS.indexOf(m[1]) + 1, Number(m[2])); add(MONTHS.indexOf(m[1]) + 1, Number(m[3]));
  }
  for (const m of t.matchAll(/\b(\d{4})-(\d\d)-(\d\d)\b/g)) add(Number(m[2]), Number(m[3]));
  for (const m of t.matchAll(/(?<![\d/.$])\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b(?![/\d])/g)) add(Number(m[1]), Number(m[2]));
  return out;
}

/** Weekdays the owner wrote (0 is Sunday). */
function ownerWeekdays(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.toLowerCase().matchAll(/\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|sday|nesday|rsday|urday)?s?\b(?!\s*-)/g)) {
    // "sat down", "wed" as a verb, "sun" in the sky: only count a short form when it follows a day word.
    const short = !/day$/.test(m[0].replace(/s$/, ""));
    const before = text.toLowerCase().slice(0, m.index!);
    if (short && !/\b(on|by|this|next|every|until|till|before|after|for|from|to)\s$/.test(before)) continue;
    // "not Friday", "any day but Monday": a day ruled out is not the day asked for.
    if (/\b(not|no|except|but|besides|other than|apart from)\s+(on\s+)?(a\s+)?$/.test(before)) continue;
    out.add(DAYS.indexOf(m[1].slice(0, 3)));
  }
  return [...out];
}

/** A day of the month the owner wrote without the month: "Monday the 1st". */
const ownerDaysOfMonth = (text: string) => [...text.toLowerCase().matchAll(/\bthe (\d{1,2})(?:st|nd|rd|th)\b/g)].map((m) => Number(m[1]));

/** The date in one "when" field, when it is written out in full (2026-12-04). */
function fieldDate(v: string): (Day & { weekday: number }) | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:$|[t\s])/i.exec(v.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return { month: mo, day: d, weekday: date.getUTCDay() };
}

/** Words that make a date or weekday a starting point, not the day itself: "the day after the 4th", "by Friday". */
const RELATIVE = /\b(day|days|week|weeks|month) (after|before|later|earlier|prior|from)\b|\b(following|preceding|by|before|after|until|till|since|no later than|deadline|due|instead of|not on|moved? (it )?from|reschedul\w*|push\w*|bump\w*|was on|used to be)\b/i;

// ---------- money ----------

const money = (s: string) => Number(s.replace(/,/g, ""));

/** Amounts of money the owner wrote, and every other number beside them (hours, counts) that a total could be built from. */
export function ownerAmounts(text: string): { stated: number[]; numbers: number[] } {
  const t = text.toLowerCase();
  const stated: number[] = [];
  for (const m of t.matchAll(/[$€£]\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(k\b)?/g)) stated.push(money(m[1] + (m[2] ?? "")) * (m[3] ? 1000 : 1));
  for (const m of t.matchAll(/\b(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*(?:dollars?|bucks|usd)\b/g)) stated.push(money(m[1] + (m[2] ?? "")));
  const numbers = [...t.matchAll(/(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?![\d:/-]|\.\d)/g)].map((m) => money(m[1] + (m[2] ?? "")));
  return { stated, numbers: [...stated, ...numbers] };
}

/** Words that mean the amount is worked out, not copied: a discount, tax, a split, a rate over time. */
const WORKED_OUT = /%|\b(percent|discount|off|tax|vat|gst|tip|split|half|third|quarter|double|twice|each|per|every|plus|minus|less|extra|another|remaining|rest|balance|deposit|prorat\w*|round\w*|usual|same as|standard|normal|regular|whatever|quote[ds]?|estimate[ds]?|agreed)\b/i;
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** Can this amount be built from the owner's numbers: one of them, a product of two, or a sum of up to four of those? */
function buildable(amount: number, numbers: number[]): boolean {
  const base = [...new Set(numbers)].slice(0, 12);
  const parts = new Set(base);
  for (const a of base) for (const b of base) { parts.add(Math.round(a * b * 100) / 100); parts.add(Math.round((a - b) * 100) / 100); }
  const list = [...parts].filter((x) => x > 0 && x <= amount + 0.005).slice(0, 80);
  if (list.some((x) => near(x, amount))) return true;
  for (let i = 0; i < list.length; i++) for (let j = i; j < list.length; j++) {
    const two = list[i] + list[j];
    if (near(two, amount)) return true;
    if (two > amount) continue;
    for (let k = j; k < list.length; k++) {
      const three = two + list[k];
      if (near(three, amount)) return true;
      if (three > amount) continue;
      for (let l = k; l < list.length; l++) if (near(three + list[l], amount)) return true;
    }
  }
  return false;
}

function fieldAmount(v: string | number): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = v.trim().replace(/^[$€£]\s*/, "");
  return /^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(s) ? money(s) : null;
}

/**
 * A plain reason to ask, or null when the action's times, dates and amounts
 * are the ones the owner wrote (or the owner wrote none to compare).
 */
export function detailMismatch(args: Record<string, unknown>, ownerText: string[], today: Date = new Date()): string | null {
  const said = ownerText.join("\n");
  const all = fields(args);
  const when = all.filter((f) => WHEN_KEY.test(snake(f.key)) && typeof f.value === "string") as { key: string; value: string }[];

  const times = ownerTimes(said);
  if (times.size) {
    for (const f of when) {
      const t = fieldTime(f.value);
      if (t !== null && !times.has(t)) return `This is set for ${showTime(t)}, which isn't a time the owner gave.`;
    }
  }

  const relative = RELATIVE.test(said);
  const dates = ownerDates(said);
  // A weekday that is part of a name in the action ("the Saturday brisket special") is a name, not a date.
  const named = all.filter((f) => !WHEN_KEY.test(snake(f.key)) && typeof f.value === "string").map((f) => String(f.value).toLowerCase()).join("\n");
  const weekdays = ownerWeekdays(said).filter((w) => !new RegExp(`\\b${DAY_NAMES[w].toLowerCase()}\\b`).test(named));
  // Dates the owner gave by words: "today", "tonight", "tomorrow", by this machine's calendar.
  const local = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const plusDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const asDay = (d: Date): Day => ({ month: d.getMonth() + 1, day: d.getDate() });
  const spoken: Day[] = [];
  if (/\b(today|tonight|this (morning|afternoon|evening))\b/i.test(said)) spoken.push(asDay(local));
  if (/\btomorrow\b/i.test(said)) spoken.push(asDay(plusDays(local, 1)));
  // "starting Dec 8 for three days": the last day is worked out from the first.
  const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1 };
  const spans = [...said.toLowerCase().matchAll(/\b(?:for|over)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|a)\s+(day|night|week)s?\b/g)]
    .map((m) => (WORDS[m[1]] ?? Number(m[1])) * (m[2] === "week" ? 7 : 1));
  const starts = [...dates.map((d) => new Date(local.getFullYear(), d.month - 1, d.day)), ...spoken.map((d) => new Date(local.getFullYear(), d.month - 1, d.day))];
  const worked: Day[] = spans.flatMap((n) => starts.flatMap((s) => [asDay(plusDays(s, n)), asDay(plusDays(s, n - 1))]));
  const daysOfMonth = ownerDaysOfMonth(said);
  if (!relative) {
    for (const f of when) {
      const d = fieldDate(f.value);
      if (!d) continue;
      if ([...spoken, ...worked].some((x) => sameDay(x, d))) continue;
      if (dates.length) {
        if (!dates.some((x) => sameDay(x, d))) return `This is set for ${MONTHS[d.month - 1][0].toUpperCase()}${MONTHS[d.month - 1].slice(1)} ${d.day}, which isn't a date the owner gave.`;
      } else if (daysOfMonth.length) {
        if (!daysOfMonth.includes(d.day)) return `This is set for the ${d.day}${ordinal(d.day)}, which isn't a day the owner gave.`;
      } else if (weekdays.length === 1 && d.weekday !== weekdays[0]) {
        return `This is set for a ${DAY_NAMES[d.weekday]}, but the owner said ${DAY_NAMES[weekdays[0]]}.`;
      }
    }
  }

  const { stated, numbers } = ownerAmounts(said);
  if (stated.length && !WORKED_OUT.test(said)) {
    // When the action carries a total, that is what is compared: how it is split into lines is not the owner's detail.
    const amounts = all.filter((f) => AMOUNT_KEY.test(snake(f.key)));
    const totals = amounts.filter((f) => TOTAL_KEY.test(snake(f.key)) && fieldAmount(f.value) !== null);
    for (const f of totals.length ? totals : amounts) {
      const a = fieldAmount(f.value);
      if (a !== null && a > 0 && !buildable(a, numbers)) return `This uses an amount of ${a}, which doesn't come from the amounts the owner gave.`;
    }
  }
  return null;
}
