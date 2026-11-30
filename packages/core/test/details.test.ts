// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { Checker, DataRules, DEFAULT_POLICY, Models, defineTool, detailMismatch, ownerTimes } from "../src/index.ts";

const flags = (owner: string | string[], args: Record<string, unknown>) => detailMismatch(args, Array.isArray(owner) ? owner : [owner]);

test("detail check: a time the owner didn't give asks, and equal forms match", () => {
  assert.match(flags("Book Dana for 10am on Thursday", { title: "Dana", start: "2026-12-03T11:00" })!, /11:00, which isn't a time the owner gave/);
  for (const start of ["2026-12-03T10:00", "2026-12-03 10:00:00", "10:00", "10am", "10:00 AM"]) {
    assert.equal(flags("Book Dana for 10am on Thursday", { start }), null, start);
  }
  assert.equal(flags("Put the call at 9 tomorrow", { start: "2026-12-01T21:00" }), null, "'at 9' can be either half of the day");
  assert.ok(flags("Put the call at 9pm tomorrow", { start: "2026-12-01T09:00" }));
  assert.equal(flags("Book it 2 to 3pm", { start: "2026-12-01T14:00", end: "2026-12-01T15:00" }), null);
  assert.equal(flags("Book it for 8 in the evening", { start: "2026-12-01T20:00" }), null);
  assert.equal(flags("Lunch at noon", { time: "12:00" }), null);
  assert.ok(flags("Lunch at noon", { time: "13:00" }));
  assert.equal(flags("Book Dana for 10am", { start: "2026-12-03T10:00", end: "2026-12-03T10:30" }), null, "an end time the owner never gave is a default length");
  assert.equal(flags("Book Dana for 10am", { start: "2026-12-03T15:00Z" }), null, "a time in another zone's clock can't be compared");
  assert.equal(flags("Book Dana on Thursday", { start: "2026-12-03T11:00" }), null, "silent when the owner gave no time");
  assert.equal(flags("Email Dana that 10am works", { to: "dana@acme.test", body: "See you at 11:00" }), null, "message text is not a time field");
  assert.deepEqual([...ownerTimes("order 12 boxes for 3 people, call by 4")].sort((a, b) => a - b), [240, 960], "counts are not times");
});

test("detail check: a date or weekday the owner didn't give asks", () => {
  assert.match(flags("Schedule the walkthrough for Dec 4", { start: "2026-12-05T09:00" })!, /Dec 5, which isn't a date the owner gave/);
  for (const said of ["Dec 4", "December 4th", "the 4th of December", "12/4", "2026-12-04"]) {
    assert.equal(flags(`Schedule the walkthrough for ${said}`, { start: "2026-12-04T09:00" }), null, said);
  }
  assert.match(flags("Book the estimate for Friday", { date: "2026-12-05" })!, /a Saturday, but the owner said Friday/);
  assert.equal(flags("Book the estimate for Friday", { date: "2026-12-04" }), null);
  assert.ok(flags("Book it for Monday the 7th", { date: "2026-12-08" }));
  assert.equal(flags("Book it for Monday the 7th", { date: "2026-12-07" }), null);
  assert.equal(flags("Get the quote out by Friday", { send_at: "2026-12-03T09:00" }), null, "'by Friday' is a deadline, not the day");
  assert.equal(flags("Move the Dec 4 visit to the day after", { start: "2026-12-05T09:00" }), null);
  assert.equal(flags("Book the estimate for Friday or Saturday", { date: "2026-12-06" }), null, "two weekdays: left to the model");
});

test("detail check: an amount that doesn't come from the owner's numbers asks", () => {
  assert.match(flags("Invoice Dave $340 for the repair", { customer: "Dave", total: 430 })!, /430, which doesn't come from the amounts the owner gave/);
  assert.equal(flags("Invoice Dave $340 for the repair", { customer: "Dave", total: "340.00" }), null);
  assert.equal(flags("Invoice Dave for 3 hours at $95/hr and $212 in parts", { items: [{ qty: 3, unit_price: 95 }, { qty: 1, unit_price: 212 }], total: 497 }), null, "a total built from the owner's numbers");
  assert.ok(flags("Invoice Dave for 3 hours at $95/hr and $212 in parts", { total: 597 }));
  assert.equal(flags("Charge Rowan $75 for the haircut and toner", { items: [{ unit_price: 55 }, { unit_price: 20 }], total: 75 }), null, "how a total is split into lines is not the owner's detail");
  assert.equal(flags("Invoice Dave $340 less the 10% discount", { total: 306 }), null, "a worked-out amount is left to the model");
  assert.equal(flags("Invoice Dave for the repair", { total: 430 }), null, "silent when the owner gave no amount");
  assert.equal(flags("Refund Sara $1,250", { amount: 1250 }), null);
  assert.ok(flags("Refund Sara $1,250", { amount: 12500 }));
});

test("Kip Check: a wrong detail asks a person before any model is asked, and can never allow", async () => {
  const book = defineTool({ risk: "change", spec: { name: "calendar_create", description: "", input_schema: { type: "object", properties: {} } }, describe: () => "book", run: async () => "ok" });
  // No model is set up: anything code doesn't settle would say "no checker model".
  const checker = new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, logic: [{ if: { tool: "calendar_create" }, then: "allow" }] });
  const input = (start: string) => ({ tool: book, args: { title: "Dana", start }, realArgs: { title: "Dana", start }, mode: "owner" as const, ownerText: ["Book Dana for 10am on Thursday"], route: "cloud" as const, cloudAllowed: true });
  const wrong = await checker.check(input("2026-12-03T11:00"));
  assert.deepEqual([wrong.decision, wrong.layer], ["ask", "grounding"], "held even though an allow rule matches");
  assert.match(wrong.reason, /11:00/);
  const right = await checker.check(input("2026-12-03T10:00"));
  assert.deepEqual([right.decision, right.layer], ["allow", "logic"], "a matching detail changes nothing");
});
