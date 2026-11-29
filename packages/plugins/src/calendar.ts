// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// Calendar: lets Kip see the business's appointments, find open times, and
// book, move or cancel appointments once the owner says so.
//
//   { "name": "calendar", "use": "calendar", "env": {
//       "CALENDAR_PROVIDER": "icloud", "CALENDAR_USERNAME": "you@icloud.com", "CALENDAR_PASSWORD": "app password",
//       "CALENDAR_NAME": "Jobs", "CALENDAR_TIMEZONE": "America/Indiana/Indianapolis",
//       "CALENDAR_WORK_HOURS": "Mon-Fri 08:00-17:00; Sat 09:00-12:00" } }
//
// Booking works with any CalDAV calendar that takes an app password (iCloud,
// Fastmail, Nextcloud, Zoho and others; set CALENDAR_URL for ones not listed).
// Google and Outlook calendars can be added read-only, through their private
// iCal address, in CALENDAR_ICS_URLS: Kip then counts them as busy time.
//
// Kip never adds guests to an appointment, so booking never emails anyone by
// itself. Customer details go in the appointment's notes.
import { randomUUID } from "node:crypto";
import { createDAVClient, type DAVCalendar, type DAVCalendarObject } from "tsdav";
import ical, { type VEvent } from "node-ical";
import { z } from "zod";
import { action, defineIntegration } from "@quietrobot/kip-integrations";
import { formatLocal, localParts, parseHours, parseLocal, plainLocal } from "./lib/time.ts";

const SERVERS: Record<string, string> = {
  icloud: "https://caldav.icloud.com",
  fastmail: "https://caldav.fastmail.com/dav/calendars",
  zoho: "https://calendar.zoho.com/caldav",
  yahoo: "https://caldav.calendar.yahoo.com",
};
const env = (k: string, d = "") => process.env[k]?.trim() || d;
const TZ = env("CALENDAR_TIMEZONE", Intl.DateTimeFormat().resolvedOptions().timeZone);
try { new Intl.DateTimeFormat("en-US", { timeZone: TZ }); } catch { throw new Error(`"${TZ}" isn't a time zone. Use one like America/Chicago.`); }
const HOURS = parseHours(env("CALENDAR_WORK_HOURS", "Mon-Fri 08:00-17:00"));
const BUFFER = Number(env("CALENDAR_BUFFER_MINUTES", "0"));
const provider = env("CALENDAR_PROVIDER").toLowerCase();
if (provider && !SERVERS[provider] && !env("CALENDAR_URL")) throw new Error(`Kip doesn't know the calendar provider "${provider}". Use ${Object.keys(SERVERS).join(", ")}, or set CALENDAR_URL.`);
const SERVER = env("CALENDAR_URL", SERVERS[provider]);
const FEEDS = env("CALENDAR_ICS_URLS").split(/[\s,]+/).filter(Boolean);
if (!SERVER && !FEEDS.length) throw new Error("Set CALENDAR_PROVIDER (or CALENDAR_URL) with CALENDAR_USERNAME and CALENDAR_PASSWORD to book appointments, or CALENDAR_ICS_URLS to read a calendar.");

interface Appt { id?: string; title: string; start: Date; end: Date; allDay: boolean; where?: string; notes?: string; busy: boolean; repeats: boolean; source: string }

// ---------- the bookable CalDAV calendar ----------

let calendarP: Promise<{ client: Awaited<ReturnType<typeof createDAVClient>>; cal: DAVCalendar }> | null = null;
function bookable() {
  if (!SERVER) throw new Error("This calendar is read-only. To book appointments, the owner sets CALENDAR_PROVIDER or CALENDAR_URL with a username and app password.");
  calendarP ??= (async () => {
    let client;
    try {
      client = await createDAVClient({ serverUrl: SERVER, credentials: { username: env("CALENDAR_USERNAME"), password: process.env.CALENDAR_PASSWORD ?? "" }, authMethod: "Basic", defaultAccountType: "caldav" });
    } catch (e) {
      throw new Error(/401|unauthori/i.test(String(e)) ? "The calendar didn't accept the username and password. Use an app password from your calendar provider." : `Couldn't reach the calendar at ${SERVER}: ${(e as Error).message}`);
    }
    const cals = (await client.fetchCalendars()).filter((c) => !c.components || c.components.includes("VEVENT"));
    const want = env("CALENDAR_NAME").toLowerCase();
    const name = (c: DAVCalendar) => String(c.displayName ?? "").toLowerCase();
    const cal = want ? cals.find((c) => name(c) === want) : cals[0];
    if (!cal) throw new Error(want ? `There's no calendar called "${env("CALENDAR_NAME")}". The calendars are: ${cals.map((c) => c.displayName).join(", ")}.` : "This account has no calendars.");
    return { client, cal };
  })().catch((e) => { calendarP = null; throw e; });
  return calendarP;
}

const idOf = (o: DAVCalendarObject) => decodeURIComponent(o.url.split("/").filter(Boolean).at(-1) ?? "");

function eventsIn(ics: string, from: Date, to: Date, source: string, id?: string): Appt[] {
  const parsed = ical.sync.parseICS(ics);
  const out: Appt[] = [];
  for (const v of Object.values(parsed)) {
    if (!v || v.type !== "VEVENT") continue;
    const ev = v as VEvent;
    if (ev.status === "CANCELLED") continue;
    // Overrides of single repeats are applied by their main event.
    if (ev.recurrenceid && !ev.rrule) continue;
    const busy = ev.transparency !== "TRANSPARENT";
    // Look a few days back so events that started earlier but are still going are found.
    for (const inst of ical.expandRecurringEvent(ev, { from: new Date(from.getTime() - 3 * 86_400_000), to, expandOngoing: true })) {
      const start = new Date(inst.start), end = new Date(inst.end ?? inst.start);
      if (end <= from || start >= to) continue;
      const e = inst.event ?? ev;
      out.push({ id, title: String((e.summary as unknown as { val?: string })?.val ?? e.summary ?? "(no title)"), start, end, allDay: inst.isFullDay, where: e.location ? String(e.location) : undefined, notes: e.description ? String(e.description) : undefined, busy, repeats: !!ev.rrule, source });
    }
  }
  return out;
}

const feedCache = new Map<string, { at: number; text: string }>();
async function feed(url: string) {
  const hit = feedCache.get(url);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.text;
  const res = await fetch(url.replace(/^webcal:/i, "https:"), { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`a read-only calendar answered ${res.status}`);
  const text = await res.text();
  feedCache.set(url, { at: Date.now(), text });
  return text;
}

async function appointments(from: Date, to: Date): Promise<{ list: Appt[]; problems: string[] }> {
  const list: Appt[] = [];
  const problems: string[] = [];
  if (SERVER) {
    const { client, cal } = await bookable();
    const objs = await client.fetchCalendarObjects({ calendar: cal, timeRange: { start: from.toISOString(), end: to.toISOString() } });
    for (const o of objs) if (o.data) list.push(...eventsIn(o.data, from, to, String(cal.displayName ?? "calendar"), idOf(o)));
  }
  await Promise.all(FEEDS.map(async (u, i) => {
    try { list.push(...eventsIn(await feed(u), from, to, `read-only calendar ${i + 1}`)); }
    catch (e) { problems.push(`Couldn't read read-only calendar ${i + 1}: ${(e as Error).message}`); }
  }));
  list.sort((a, b) => a.start.getTime() - b.start.getTime());
  return { list, problems };
}

function describe(a: Appt) {
  const when = a.allDay
    ? `${new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(a.start)} (all day)`
    : `${formatLocal(a.start, TZ)} to ${formatLocal(a.end, TZ, false)}`;
  return `${when}  ${a.title}${a.where ? ` @ ${a.where}` : ""}${a.repeats ? " (repeats)" : ""}${a.busy ? "" : " (free time)"}${a.id ? `  [id ${a.id}]` : FEEDS.length && a.source.startsWith("read-only") ? `  [${a.source}]` : ""}`;
}

// ---------- writing events ----------

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
/** iCalendar lines are folded at 75 bytes. */
const fold = (line: string) => {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) { out.push(cur); cur = ""; }
    cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
};

function newEvent(uid: string, a: { title: string; start: Date; end: Date; where?: string; notes?: string }) {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Quiet Robot//Kip//EN", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    `UID:${uid}`, `DTSTAMP:${stamp(new Date())}`, `CREATED:${stamp(new Date())}`, `DTSTART:${stamp(a.start)}`, `DTEND:${stamp(a.end)}`,
    `SUMMARY:${esc(a.title)}`, ...(a.where ? [`LOCATION:${esc(a.where)}`] : []), ...(a.notes ? [`DESCRIPTION:${esc(a.notes)}`] : []),
    "END:VEVENT", "END:VCALENDAR", "",
  ].map(fold).join("\r\n");
}

async function findObject(id: string, title: string) {
  const { client, cal } = await bookable();
  const url = new URL(encodeURIComponent(id), cal.url.endsWith("/") ? cal.url : cal.url + "/").href;
  const gone = () => new Error(`There's no appointment with id ${id}. Use list_appointments to find it.`);
  let obj: DAVCalendarObject | undefined;
  try { [obj] = await client.fetchCalendarObjects({ calendar: cal, objectUrls: [url], useMultiGet: true }); }
  catch (e) { if (/404|not found/i.test(String(e))) throw gone(); throw e; }
  if (!obj?.data) throw gone();
  const events = Object.values(ical.sync.parseICS(obj.data)).filter((v) => v?.type === "VEVENT") as VEvent[];
  const ev = events[0];
  const name = String((ev?.summary as unknown as { val?: string })?.val ?? ev?.summary ?? "");
  // The title is shown on the approval card; it must be the appointment that really changes.
  if (!name.toLowerCase().includes(title.trim().toLowerCase()) || !title.trim()) throw new Error(`Appointment ${id} is "${name}", not "${title}". Check the id with list_appointments.`);
  if (events.length > 1 || ev.rrule) throw new Error(`"${name}" repeats. Kip only changes single appointments; the owner can change repeating ones in their calendar app.`);
  return { client, cal, obj, ev, name };
}

async function conflicts(start: Date, end: Date, ignoreId?: string) {
  const { list } = await appointments(new Date(start.getTime() - BUFFER * 60_000), new Date(end.getTime() + BUFFER * 60_000));
  return list.filter((a) => a.busy && (!ignoreId || a.id !== ignoreId));
}

function within(start: Date, end: Date) {
  const s = localParts(start, TZ), e = localParts(end, TZ);
  return s.date === e.date && HOURS[s.weekday].some(([a, b]) => s.minutes >= a && e.minutes <= b);
}

const when = z.string().describe('Local time in the business\'s time zone, like "2026-12-02 09:30"');

await defineIntegration({
  name: "calendar",
  actions: [
    action({
      name: "list_appointments",
      description: `List appointments between two dates (default: the next 7 days). Times are in ${TZ}.`,
      readOnly: true,
      input: { from: z.string().optional().describe('Date like "2026-12-01"'), to: z.string().optional().describe("Last day to include") },
      handler: async ({ from, to }) => {
        const start = from ? parseLocal(from, TZ) : new Date();
        const endDay = to ? parseLocal(to, TZ) : new Date(start.getTime() + 7 * 86_400_000);
        const end = to && !/\d:\d/.test(to) ? new Date(endDay.getTime() + 86_400_000) : endDay;
        if (end.getTime() - start.getTime() > 366 * 86_400_000) throw new Error("Ask for a year or less at a time.");
        const { list, problems } = await appointments(start, end);
        const lines = list.map(describe);
        return [`Appointments ${formatLocal(start, TZ)} to ${formatLocal(end, TZ)} (${TZ}):`, ...(lines.length ? lines : ["Nothing booked."]), ...problems].join("\n");
      },
    }),
    action({
      name: "find_open_times",
      description: "Find open times for an appointment of a given length, inside the business's work hours, with nothing else booked.",
      readOnly: true,
      input: {
        minutes: z.number().int().min(5).max(720),
        from: z.string().optional().describe('First day to look, like "2026-12-01". Default: now.'),
        days: z.number().int().min(1).max(60).optional().describe("How many days to look through. Default 7."),
        count: z.number().int().min(1).max(30).optional().describe("How many options to give. Default 6."),
      },
      handler: async ({ minutes, from, days, count }) => {
        const now = new Date();
        const start = from ? new Date(Math.max(parseLocal(from, TZ).getTime(), now.getTime())) : now;
        const end = new Date(start.getTime() + (days ?? 7) * 86_400_000);
        const { list, problems } = await appointments(start, end);
        const busy = list.filter((a) => a.busy).map((a) => [a.start.getTime() - BUFFER * 60_000, a.end.getTime() + BUFFER * 60_000] as const);
        const found: Date[] = [];
        // Walk in 15-minute steps from the next quarter hour.
        const step = 15 * 60_000;
        let t = Math.ceil(start.getTime() / step) * step;
        while (t < end.getTime() && found.length < (count ?? 6)) {
          const s = new Date(t), e = new Date(t + minutes * 60_000);
          if (within(s, e) && !busy.some(([a, b]) => s.getTime() < b && e.getTime() > a)) {
            found.push(s);
            t += Math.max(minutes * 60_000, 60 * 60_000); // spread the options out
            continue;
          }
          t += step;
        }
        if (!found.length) return `No open ${minutes}-minute times in the next ${days ?? 7} days.${problems.length ? "\n" + problems.join("\n") : ""}`;
        return [`Open ${minutes}-minute times (${TZ}):`, ...found.map((s) => `${formatLocal(s, TZ)} (start "${plainLocal(s, TZ)}")`), ...problems].join("\n");
      },
    }),
    action({
      name: "book_appointment",
      description: "Put an appointment on the business's calendar. Nobody is invited or emailed; put the customer's name, phone and address in the title, location and notes. Refuses if the time clashes with something already booked, unless allow_overlap is true.",
      risk: "change",
      label: "Book \"{title}\" at {start}",
      input: {
        title: z.string().min(1).max(200), start: when, minutes: z.number().int().min(5).max(24 * 60),
        location: z.string().max(300).optional(), notes: z.string().max(4000).optional(), allow_overlap: z.boolean().optional(),
      },
      handler: async ({ title, start, minutes, location, notes, allow_overlap }) => {
        const s = parseLocal(start, TZ), e = new Date(s.getTime() + minutes * 60_000);
        if (s.getTime() < Date.now() - 5 * 60_000) throw new Error(`${formatLocal(s, TZ)} is in the past.`);
        if (!allow_overlap) {
          const clash = await conflicts(s, e);
          if (clash.length) throw new Error(`That clashes with: ${clash.map(describe).join("; ")}. Pick another time, or book anyway with allow_overlap.`);
        }
        const { client, cal } = await bookable();
        const uid = `${randomUUID()}@kip`;
        const res = await client.createCalendarObject({ calendar: cal, filename: `${uid.replace("@", "-")}.ics`, iCalString: newEvent(uid, { title, start: s, end: e, where: location, notes }) });
        if (!res.ok) throw new Error(`The calendar didn't save it (it answered ${res.status}).`);
        return `Booked "${title}" ${formatLocal(s, TZ)} to ${formatLocal(e, TZ, false)}${location ? ` at ${location}` : ""}. [id ${uid.replace("@", "-")}.ics]${within(s, e) ? "" : "\nNote: that's outside the usual work hours."}`;
      },
    }),
    action({
      name: "move_appointment",
      description: "Move an appointment to a new time. Give its id from list_appointments and its title (as a check that it's the right one).",
      risk: "change",
      label: "Move \"{title}\" to {new_start}",
      input: { id: z.string(), title: z.string(), new_start: when, minutes: z.number().int().min(5).max(24 * 60).optional().describe("New length. Default: keep the same length."), allow_overlap: z.boolean().optional() },
      handler: async ({ id, title, new_start, minutes, allow_overlap }) => {
        const { client, obj, ev, name } = await findObject(id, title);
        const oldStart = new Date(ev.start), oldEnd = new Date(ev.end ?? ev.start);
        if ((ev.start as unknown as { dateOnly?: boolean }).dateOnly) throw new Error(`"${name}" is an all-day event. The owner can move it in their calendar app.`);
        const s = parseLocal(new_start, TZ), e = new Date(s.getTime() + (minutes ? minutes * 60_000 : oldEnd.getTime() - oldStart.getTime()));
        if (!allow_overlap) {
          const clash = await conflicts(s, e, id);
          if (clash.length) throw new Error(`That clashes with: ${clash.map(describe).join("; ")}. Pick another time, or move it anyway with allow_overlap.`);
        }
        const seq = Number(obj.data.match(/^SEQUENCE:(\d+)/m)?.[1] ?? 0) + 1;
        const data = String(obj.data)
          .replace(/\r?\n[ \t]/g, "") // unfold, then rewrite only the times
          .replace(/^DTSTART[^:\r\n]*:.*$/m, `DTSTART:${stamp(s)}`)
          .replace(/^DTEND[^:\r\n]*:.*$/m, `DTEND:${stamp(e)}`)
          .replace(/^DURATION:.*\r?\n/m, "")
          .replace(/^SEQUENCE:.*\r?\n/m, "")
          .replace(/^DTSTAMP:.*$/m, `DTSTAMP:${stamp(new Date())}\r\nSEQUENCE:${seq}`);
        const withEnd = /^DTEND/m.test(data) ? data : data.replace(/^(DTSTART:.*)$/m, `$1\r\nDTEND:${stamp(e)}`);
        const res = await client.updateCalendarObject({ calendarObject: { ...obj, data: withEnd.split(/\r?\n/).map(fold).join("\r\n") } });
        if (!res.ok) throw new Error(`The calendar didn't save the change (it answered ${res.status}). It may have just been changed by someone else; list the appointments again.`);
        return `Moved "${name}" from ${formatLocal(oldStart, TZ)} to ${formatLocal(s, TZ)}–${formatLocal(e, TZ, false)}.${within(s, e) ? "" : "\nNote: that's outside the usual work hours."}`;
      },
    }),
    action({
      name: "cancel_appointment",
      description: "Cancel an appointment: it's taken off the calendar. Give its id from list_appointments and its title (as a check that it's the right one). Nobody is emailed.",
      risk: "change",
      destructive: true,
      label: "Cancel \"{title}\"",
      input: { id: z.string(), title: z.string() },
      handler: async ({ id, title }) => {
        const { client, obj, ev, name } = await findObject(id, title);
        const res = await client.deleteCalendarObject({ calendarObject: obj });
        if (!res.ok) throw new Error(`The calendar didn't cancel it (it answered ${res.status}).`);
        const s = new Date(ev.start);
        return `Canceled "${name}" on ${formatLocal(s, TZ)}. To put it back: book_appointment with title "${name}", start "${plainLocal(s, TZ)}"${ev.end ? `, minutes ${Math.round((new Date(ev.end).getTime() - s.getTime()) / 60_000)}` : ""}${ev.location ? `, location "${ev.location}"` : ""}.`;
      },
    }),
  ],
}).serveStdio();
