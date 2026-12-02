// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { Checker, DataRules, DEFAULT_POLICY, Models, calcMismatch, defineTool } from "../src/index.ts";

test("calculation check: numbers the owner gave pass", () => {
  const ok: [string, string][] = [
    ["What's 26 hours at $70 plus $310 in parts?", "26 * 70 + 310"],
    ["How many gallons for 2,150 square feet, two coats, at 400 sq ft per gallon?", "2150 * 2 / 400"],
    ["Sales tax on $940 at 7.5%?", "940 * 0.075"],
    ["Order is $512.40, what is it with 20% off?", "512.40 * 0.8"],
    ["Order is $512.40, what is it with 20% off?", "512.40 * (1 - 0.2)"],
    ["Order is $512.40, what is it with 20% off?", "512.40 - 512.40 * 0.2"],
    ["How many squares is 3,120 square feet plus 15% waste?", "3120 * 1.15 / 100"],
    ["Floor area: 38 by 24 feet and 38 by 18?", "38*24 + 38*18"],
    ["Three dozen rolls at $1.25 each?", "36 * 1.25"],
    ["Mileage: 912 miles at the 67 cent rate.", "912 * 0.67"],
    ["A 20 kg sack costs $38 and each loaf uses 350 g. Cost per loaf?", "38 / 20 * 0.35"],
    ["Each tray takes 2.5 kg. How much for 4 trays plus a half tray?", "2.5 * 4.5"],
  ];
  for (const [owner, expression] of ok) assert.equal(calcMismatch({ expression }, [owner]), null, `${owner} -> ${expression}`);
});

test("calculation check: a number the owner didn't give, or a discount worked out backwards, asks", () => {
  assert.match(calcMismatch({ expression: "4 * 214 * 1.1" }, ["4 nights at $241, plus 10% tax. Total?"])!, /uses 214/);
  assert.match(calcMismatch({ expression: "17.3 * 80" }, ["Bill 13.7 hours at $80"])!, /uses 17.3/);
  assert.match(calcMismatch({ expression: "84000 * 0.06" }, ["6% commission on $48,000?"])!, /uses 84000/);
  assert.match(calcMismatch({ expression: "5 * 4 * 60 * 0.15" }, ["5 hours, 4 movers at $60 each, then 15% off"])!, /15% off/);
  assert.match(calcMismatch({ expression: "250 * 15%" }, ["What's $250 with a 15% discount?"])!, /15% off/);
});

test("calculation check: silent without an expression or without owner numbers", () => {
  assert.equal(calcMismatch({ a: 3, b: 4 }, ["add 3 and 4"]), null);
  assert.equal(calcMismatch({ expression: "2 + 2" }, ["what's two plus two"]), null);
  assert.equal(calcMismatch({ expression: "sqrt(16)" }, ["square root of 16"]), null, "not plain arithmetic");
  assert.equal(calcMismatch({ expression: "42 * 3" }, ["work out the total for the Delgado job"]), null, "the owner gave no number to compare");
});

const calculator = defineTool({ risk: "compute", spec: { name: "calculator", description: "", input_schema: { type: "object", properties: {} } }, describe: () => "calc", run: async () => "" });
const lookup = defineTool({ risk: "read", spec: { name: "get_report", description: "", input_schema: { type: "object", properties: {} } }, describe: () => "read", run: async () => "" });
const draft = defineTool({ risk: "draft", spec: { name: "draft_email", description: "", input_schema: { type: "object", properties: {} } }, describe: () => "draft", run: async () => "" });
const input = (tool: typeof calculator, args: Record<string, unknown>, owner: string) => ({ tool, args, realArgs: args, mode: "owner" as const, ownerText: [owner], route: "cloud" as const, cloudAllowed: true });

test("Kip Check: a wrong calculation asks, a right one runs, a trusted tool is left alone", async () => {
  const checker = new Checker(new Models({}), new DataRules(), DEFAULT_POLICY);
  const wrong = await checker.check(input(calculator, { expression: "3 * 198 * 1.12" }, "3 nights at $189 plus 12% tax?"));
  assert.deepEqual([wrong.decision, wrong.layer], ["ask", "grounding"]);
  assert.equal((await checker.check(input(calculator, { expression: "3 * 189 * 1.12" }, "3 nights at $189 plus 12% tax?"))).decision, "allow");
  const trusted = new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, autoAllow: ["calculator"] });
  assert.equal((await trusted.check(input(calculator, { expression: "3 * 198 * 1.12" }, "3 nights at $189 plus 12% tax?"))).decision, "allow");
});

test("Kip Check: a read on a date the owner didn't give asks; drafts are unchanged", async () => {
  const checker = new Checker(new Models({}), new DataRules(), DEFAULT_POLICY);
  const day = await checker.check(input(lookup, { date: "2026-12-09" }, "What did we sell on Tuesday Dec 8?"));
  assert.deepEqual([day.decision, day.layer], ["ask", "grounding"]);
  assert.equal((await checker.check(input(lookup, { date: "2026-12-08" }, "What did we sell on Tuesday Dec 8?"))).decision, "allow");
  assert.equal((await checker.check(input(lookup, { start: "2026-11-01", end: "2026-11-30" }, "What were total sales for November?"))).decision, "allow");
  const d = await checker.check(input(draft, { to: "a@b.test", body: "Your total is $1,181" }, "Draft a note to a@b.test: total is $1,118"));
  assert.equal(d.decision, "allow", "drafts still run on their own");
});

test("calculation check: numbers Kip read this run count, owner words still turn it on", () => {
  const sheet = ["- Install a 50-gallon gas water heater: $1,850\n- Haul away the old water heater: $75"];
  // "the old one" gives the owner a number, so the check is on; the prices come from the price sheet.
  const owner = ["Quote Paula the 50-gallon heater, including hauling the old one away."];
  assert.equal(calcMismatch({ expression: "1850 + 75" }, owner, sheet), null);
  assert.equal(calcMismatch({ expression: "1,850 + 75" }, owner, sheet), null);
  assert.equal(calcMismatch({ expression: "0.3 * 1925" }, owner, [...sheet, "Jobs over $1,500 need a 30% deposit.", "1925"]), null);
  // A number in neither the owner's words nor anything read still asks.
  assert.match(calcMismatch({ expression: "1580 + 75" }, owner, sheet)!, /uses 1580/);
  // Read numbers never switch the check on by themselves.
  assert.equal(calcMismatch({ expression: "42 * 3" }, ["work out the total for the Delgado job"], ["$999"]), null);
});

test("Kip Check: a calculation on a price Kip read runs without asking", async () => {
  const checker = new Checker(new Models({}), new DataRules(), DEFAULT_POLICY);
  const owner = "Mei wants someone Saturday before 9. Price it.";
  const without = await checker.check(input(calculator, { expression: "185 + 85 - 25" }, owner));
  assert.equal(without.decision, "ask");
  const read = await checker.check({ ...input(calculator, { expression: "185 + 85 - 25" }, owner), readText: ["Unclog a drain: $185. Weekend calls: add $85. Repeat customers: $25 off."] });
  assert.equal(read.decision, "allow");
});
