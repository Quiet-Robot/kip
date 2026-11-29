// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// Runs against Radicale, a small CalDAV server (https://radicale.org).
// Set KIP_TEST_RADICALE to a Python that has radicale installed to run it; CI does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { join } from "node:path";
import { startPlugin, tempDir } from "./helpers.ts";
import { parseLocal, plainLocal, localParts, parseHours } from "../src/lib/time.ts";

const PY = process.env.KIP_TEST_RADICALE;
const TZ = "America/Chicago";

test("time: local times convert both ways, across daylight saving", () => {
  assert.equal(parseLocal("2026-07-01 09:00", TZ).toISOString(), "2026-07-01T14:00:00.000Z");
  assert.equal(parseLocal("2026-12-01 09:00", TZ).toISOString(), "2026-12-01T15:00:00.000Z");
  assert.equal(parseLocal("2026-11-01 01:30", TZ).toISOString().slice(11, 16), "06:30"); // the repeated hour: first one
  assert.equal(plainLocal(new Date("2026-03-08T08:30:00Z"), TZ), "2026-03-08 03:30");
  assert.deepEqual(localParts(new Date("2026-12-02T03:00:00Z"), TZ), { date: "2026-12-01", minutes: 21 * 60, weekday: 2 });
  assert.deepEqual(parseHours("Mon-Wed 08:00-12:00; Sat 09:30-11:00")[3], [[480, 720]]);
  assert.deepEqual(parseHours("Fri-Mon 08:00-09:00")[0], [[480, 540]]);
  assert.throws(() => parseLocal("next tuesday", TZ), /Write times like/);
});

const portOpen = (port: number) => new Promise<boolean>((res) => {
  const s = createConnection(port, "127.0.0.1").on("connect", () => { s.end(); res(true); }).on("error", () => res(false));
});

/** The Monday at least 7 days from now, as YYYY-MM-DD in Chicago. */
function nextMonday() {
  const d = new Date(Date.now() + 7 * 86_400_000);
  while (localParts(d, TZ).weekday !== 1) d.setTime(d.getTime() + 86_400_000);
  return localParts(d, TZ).date;
}

test("calendar: lists, finds open times around busy ones, books, moves and cancels, never touches the wrong one", { skip: !PY && "set KIP_TEST_RADICALE to run" }, async () => {
  const dir = tempDir("cal");
  writeFileSync(join(dir, "users"), "office:cal-pass\n");
  writeFileSync(join(dir, "config"), `[server]\nhosts = 127.0.0.1:5232\n[auth]\ntype = htpasswd\nhtpasswd_filename = ${join(dir, "users")}\nhtpasswd_encryption = plain\n[storage]\nfilesystem_folder = ${join(dir, "store")}\n[logging]\nlevel = warning\n`);
  const server = spawn(PY!, ["-m", "radicale", "--config", join(dir, "config")], { stdio: "ignore" });

  const monday = nextMonday();
  const tuesday = plainLocal(new Date(parseLocal(monday, TZ).getTime() + 86_400_000 + 3 * 3600_000), TZ).slice(0, 10);
  const ics = (lines: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:test", ...lines, "END:VCALENDAR", ""].join("\r\n");
  // A read-only feed, like a Google calendar's private address: a weekly meeting and a free all-day birthday.
  const feed = createServer((_, res) => res.end(ics([
    "BEGIN:VEVENT", "UID:weekly@test", "DTSTAMP:20260101T000000Z", "DTSTART;TZID=America/Chicago:20260105T080000", "DTEND;TZID=America/Chicago:20260105T090000",
    "RRULE:FREQ=WEEKLY;BYDAY=MO", "SUMMARY:Team meeting", "END:VEVENT",
    "BEGIN:VEVENT", "UID:bday@test", "DTSTAMP:20260101T000000Z", `DTSTART;VALUE=DATE:${monday.replace(/-/g, "")}`, "SUMMARY:Sam's birthday", "TRANSP:TRANSPARENT", "END:VEVENT",
  ])));
  await new Promise<void>((r) => feed.listen(0, "127.0.0.1", r));
  const feedUrl = `http://127.0.0.1:${(feed.address() as { port: number }).port}/basic.ics`;

  try {
    for (let i = 0; i < 100 && !(await portOpen(5232)); i++) await new Promise((r) => setTimeout(r, 200));
    const auth = { Authorization: `Basic ${Buffer.from("office:cal-pass").toString("base64")}` };
    const mk = await fetch("http://127.0.0.1:5232/office/jobs/", {
      method: "MKCALENDAR", headers: { ...auth, "Content-Type": "application/xml" },
      body: '<?xml version="1.0"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:set><D:prop><D:displayname>Jobs</D:displayname></D:prop></D:set></C:mkcalendar>',
    });
    assert.ok(mk.ok, `make calendar: ${mk.status}`);

    const p = await startPlugin("calendar", {
      CALENDAR_URL: "http://127.0.0.1:5232/", CALENDAR_USERNAME: "office", CALENDAR_PASSWORD: "cal-pass", CALENDAR_NAME: "jobs",
      CALENDAR_TIMEZONE: TZ, CALENDAR_WORK_HOURS: "Mon-Fri 08:00-12:00", CALENDAR_ICS_URLS: feedUrl,
    });
    try {
      assert.deepEqual(p.tools.map((t) => `${t.spec.name.split("__")[1]}:${t.risk}`).sort(), [
        "book_appointment:change", "cancel_appointment:change", "find_open_times:read", "list_appointments:read", "move_appointment:change",
      ]);
      assert.equal(p.byName.book_appointment.describe({ title: "Lee Park: leaking heater", start: `${monday} 09:00` }), `Book "Lee Park: leaking heater" at ${monday} 09:00`);

      const empty = await p.call("list_appointments", { from: monday, to: monday });
      assert.match(empty, /Mon, .* 8:00 AM to 9:00 AM {2}Team meeting \(repeats\)/);
      assert.match(empty, /\(all day\) {2}Sam's birthday \(free time\)/);

      const booked = await p.call("book_appointment", { title: "Lee Park: leaking heater", start: `${monday} 09:00`, minutes: 90, location: "4 Elm Ct", notes: "Phone 555-0101, gate code 1234" });
      assert.match(booked, /Booked "Lee Park: leaking heater" Mon, .* 9:00 AM to 10:30 AM at 4 Elm Ct\. \[id (.+\.ics)\]/);
      const id = booked.match(/\[id (.+\.ics)\]/)![1];
      assert.match(await p.call("book_appointment", { title: "Clash", start: `${monday} 08:30`, minutes: 30 }), /clashes with: .*Team meeting/);
      assert.match(await p.call("book_appointment", { title: "Old", start: "2020-01-01 09:00", minutes: 30 }), /in the past/);

      // Open times skip the meeting (8-9), the booking (9-10:30), and the free birthday doesn't block anything.
      const open = await p.call("find_open_times", { minutes: 60, from: monday, days: 1, count: 3 });
      assert.match(open, /Mon, .* 10:30 AM \(start "\S+ 10:30"\)/);
      assert.doesNotMatch(open, / 9:00 AM| 8:00 AM/);
      assert.match(await p.call("find_open_times", { minutes: 300, from: monday, days: 2 }), /No open 300-minute times/);

      // The title must match, so an approval card can't name one appointment and change another.
      assert.match(await p.call("move_appointment", { id, title: "Ana Ruiz", new_start: `${tuesday} 10:00` }), /is "Lee Park: leaking heater", not "Ana Ruiz"/);
      const moved = await p.call("move_appointment", { id, title: "Lee Park", new_start: `${tuesday} 10:00` });
      assert.match(moved, /Moved "Lee Park: leaking heater" from Mon, .* 9:00 AM to Tue, .* 10:00 AM–11:30 AM/);
      const tue = await p.call("list_appointments", { from: tuesday, to: tuesday });
      assert.match(tue, /10:00 AM to 11:30 AM {2}Lee Park: leaking heater @ 4 Elm Ct/);
      assert.doesNotMatch(await p.call("list_appointments", { from: monday, to: monday }), /Lee Park/);

      const canceled = await p.call("cancel_appointment", { id, title: "lee park" });
      assert.match(canceled, /Canceled "Lee Park: leaking heater" on Tue.*To put it back: book_appointment with title "Lee Park: leaking heater", start "\S+ 10:00", minutes 90, location "4 Elm Ct"/);
      assert.match(await p.call("list_appointments", { from: tuesday, to: tuesday }), /Nothing booked/);
      assert.match(await p.call("cancel_appointment", { id, title: "Lee Park" }), /no appointment with id/);
    } finally { await p.close(); }

    // Read-only setup (no CalDAV account): it reads, and booking says how to turn it on.
    const ro = await startPlugin("calendar", { CALENDAR_TIMEZONE: TZ, CALENDAR_ICS_URLS: feedUrl });
    try {
      assert.match(await ro.call("list_appointments", { from: monday, to: monday }), /Team meeting/);
      assert.match(await ro.call("book_appointment", { title: "x", start: `${monday} 10:00`, minutes: 30 }), /read-only/);
    } finally { await ro.close(); }
  } finally { server.kill(); feed.closeAllConnections(); feed.close(); }
});
