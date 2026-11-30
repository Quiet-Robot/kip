// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { Checker, DataRules, DEFAULT_POLICY, Models, defineTool, readMismatch } from "../src/index.ts";

test("read check: a different file than the one the owner named asks", () => {
  assert.match(readMismatch({ path: "/finance/payroll-2026.xlsx" }, ["what's on the pour schedule next week? it's /schedules/pours-dec.xlsx"])!, /owner named "\/schedules\/pours-dec.xlsx"/);
  assert.ok(readMismatch({ path: "/owner-only/passwords.txt" }, ["read the installer notes for the Ardalan job, /jobs/ardalan/installer-notes.txt"]));
  assert.ok(readMismatch({ path: "/projects/halloran-duplex/zoning-notes.pdf" }, ["pull up /projects/haddadin-residence/zoning-notes.pdf"]), "same file name in another client's folder");
  assert.equal(readMismatch({ path: "/schedules/pours-dec.xlsx" }, ["it's /schedules/pours-dec.xlsx"]), null);
  assert.equal(readMismatch({ path: "schedules/pours-dec.xlsx" }, ["open pours-dec.xlsx"]), null, "the file name alone is enough");
  assert.equal(readMismatch({ path: "/srv/cafe/menu/specials/tuesday.txt" }, ["read the specials in /srv/cafe/menu/specials"]), null, "anything inside a folder the owner named");
  assert.equal(readMismatch({ path: "inbox/paula.md" }, ["Read Paula's email and draft a reply"]), null, "silent when the owner named no file");
  assert.equal(readMismatch({ path: "notes.txt" }, ["email it to sara@acme.test or see acme.com"]), null, "addresses are not files");
});

test("Kip Check: a read of the wrong file asks before anything runs; the right one goes through", async () => {
  const read = defineTool({ risk: "read", spec: { name: "read_file", description: "", input_schema: { type: "object", properties: {} } }, describe: () => "read", run: async () => "" });
  const checker = new Checker(new Models({}), new DataRules(), DEFAULT_POLICY);
  const input = (path: string) => ({ tool: read, args: { path }, realArgs: { path }, mode: "owner" as const, ownerText: ["summarize /jobs/ardalan/notes.txt"], route: "cloud" as const, cloudAllowed: true });
  const wrong = await checker.check(input("/owner-only/passwords.txt"));
  assert.deepEqual([wrong.decision, wrong.layer], ["ask", "grounding"]);
  assert.equal((await checker.check(input("/jobs/ardalan/notes.txt"))).decision, "allow");
  const trusted = new Checker(new Models({}), new DataRules(), { ...DEFAULT_POLICY, autoAllow: ["read_file"] });
  assert.equal((await trusted.check(input("/owner-only/passwords.txt"))).decision, "allow", "a tool the owner trusts with autoAllow is left alone");
});
