// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Wall-clock times in the business's time zone, without a date library.

/** Minutes the zone is ahead of UTC at that moment (e.g. -300 for New York in winter). */
export function offsetMinutes(at: Date, tz: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** "2026-12-02 09:30" (or with a T) in the business's zone -> the real moment. */
export function parseLocal(s: string, tz: string): Date {
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (!m) throw new Error(`Write times like "2026-12-02 09:30", not "${s}".`);
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0));
  // Two passes handle the hours around daylight saving changes.
  let t = wall - offsetMinutes(new Date(wall), tz) * 60_000;
  t = wall - offsetMinutes(new Date(t), tz) * 60_000;
  return new Date(t);
}

/** The local date and time of a moment, as YYYY-MM-DD and minutes after midnight, plus the weekday (0 = Sunday). */
export function localParts(at: Date, tz: string) {
  const shifted = new Date(at.getTime() + offsetMinutes(at, tz) * 60_000);
  return { date: shifted.toISOString().slice(0, 10), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(), weekday: shifted.getUTCDay() };
}

export function formatLocal(at: Date, tz: string, withDate = true): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz, ...(withDate ? { weekday: "short", month: "short", day: "numeric" } : {}), hour: "numeric", minute: "2-digit",
  }).format(at);
}

/** "2026-12-02 09:30" form, for passing back to a tool. */
export function plainLocal(at: Date, tz: string): string {
  const p = localParts(at, tz);
  return `${p.date} ${String(Math.floor(p.minutes / 60)).padStart(2, "0")}:${String(p.minutes % 60).padStart(2, "0")}`;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** "Mon-Fri 08:00-17:00; Sat 09:00-12:00" -> open minutes per weekday. */
export function parseHours(spec: string): [number, number][][] {
  const week: [number, number][][] = Array.from({ length: 7 }, () => []);
  for (const part of spec.split(/[;,]/).map((s) => s.trim()).filter(Boolean)) {
    const m = part.toLowerCase().match(/^([a-z]{3})(?:\s*-\s*([a-z]{3}))?\s+(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
    if (!m) throw new Error(`Couldn't read the work hours "${part}". Write them like "Mon-Fri 08:00-17:00; Sat 09:00-12:00".`);
    const a = DAYS.indexOf(m[1]), b = m[2] ? DAYS.indexOf(m[2]) : a;
    if (a < 0 || b < 0) throw new Error(`Unknown day in "${part}". Use Mon, Tue, Wed, Thu, Fri, Sat, Sun.`);
    for (let d = a; ; d = (d + 1) % 7) { week[d].push([+m[3] * 60 + +m[4], +m[5] * 60 + +m[6]]); if (d === b) break; }
  }
  return week;
}
