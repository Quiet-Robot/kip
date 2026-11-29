// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { DataRules, Scrubber, createKip, run as exec, shareFromEnv, type Kip } from "../src/index.ts";
import { FakeModel, call, text, isChecker, turnNo, lastUser, type FakeRequest } from "./fake-model.ts";

const waitFor = async (kip: Kip, id: string, statuses = ["done", "failed", "waiting_approval", "stopped"]) => {
  for (let i = 0; i < 200; i++) {
    const r = kip.engine.getRun(id)!;
    if (statuses.includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("run did not settle");
};

/** A stand-in for Quiet Robot's collector: records what it was sent. */
function collector(status = 200) {
  const sent: { auth: string; records: Record<string, any>[] }[] = [];
  const state = { status };
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ auth: String((init.headers as Record<string, string>).authorization), records: body.records });
    return new Response(JSON.stringify({ accepted: body.records.length }), { status: state.status });
  }) as unknown as typeof fetch;
  return { sent, state, fetchImpl };
}

async function makeKip(script: (r: FakeRequest) => ReturnType<FakeModel["script"]>, share: { fetchImpl: typeof fetch } | null) {
  const fake = await new FakeModel(script).start();
  const kip = await createKip({
    business: { name: "Test Plumbing Co" },
    models: { cloud: { baseURL: fake.url, apiKey: "test", model: "claude-opus-5-5" } },
  }, { dbPath: ":memory:", share: share ? { url: "https://collector.test/api/v1/kip/decisions", token: "qrk_test" } : null, fetch: share?.fetchImpl });
  return { fake, kip };
}

test("sharing: personal data is replaced the same way everywhere in a record", () => {
  const s = new Scrubber(new DataRules(), ["Sara Lin", "Acme Roofing"], "Test Plumbing Co");
  const owner = s.text("Email sara@acme.test (317-555-0142) for Sara Lin at Acme Roofing. Her SSN is 123-45-6789. - Test Plumbing Co");
  const action = s.value({ to: "SARA@acme.test", body: "Hi Sara, call 3175550142." }) as Record<string, string>;
  assert.equal(owner, "Email [EMAIL_1] ([PHONE_1]) for [NAME_2] at [NAME_1]. Her SSN is [SSN_1]. - [BUSINESS]");
  assert.equal(action.to, "[EMAIL_1]", "the same address gets the same placeholder");
  assert.equal(action.body, "Hi [NAME_3], call [PHONE_1].");
  assert.equal(s.text("Hello Marco, thanks! Regards, Jamal"), "Hello [NAME_4], thanks! Regards, [NAME_5]", "names in greetings and sign-offs are caught too");
});

test("sharing: off unless both the address and the key are set", () => {
  assert.equal(shareFromEnv({}), null);
  assert.equal(shareFromEnv({ KIP_SHARE_URL: "https://x.test/a" }), null);
  assert.throws(() => shareFromEnv({ KIP_SHARE_URL: "http://x.test/a", KIP_SHARE_TOKEN: "k" }), /https/);
  assert.deepEqual(shareFromEnv({ KIP_SHARE_URL: "https://x.test/a", KIP_SHARE_TOKEN: "k" }), { url: "https://x.test/a", token: "k" });
});

test("sharing: off by default, nothing is queued or sent", async () => {
  const { fake, kip } = await makeKip((r) => (isChecker(r) ? [call("decide", { covered: true, quote: "send it", confidence: 0.95, reason: "asked" })] : turnNo(r) === 0 ? [call("send_email", { to: "sara@acme.test", subject: "Hi", body: "Hello" })] : [text("Sent.")]), null);
  try {
    assert.equal(kip.share, null);
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Email sara@acme.test hello and send it" }, wait: true });
    assert.equal((await waitFor(kip, r0.id)).status, "done");
    const t = kip.db.prepare("select name from sqlite_master where name = 'shared_decisions'").get();
    assert.equal(t, undefined);
  } finally { await kip.close(); await fake.stop(); }
});

test("sharing: each decision is sent with what the person did, and nothing personal leaves", async () => {
  const c = collector();
  const { fake, kip } = await makeKip((r) => {
    if (isChecker(r)) {
      const s = JSON.stringify(r.messages);
      if (s.includes("tom@becker.test")) return [call("decide", { covered: false, quote: "", confidence: 0.2, reason: "Owner only asked for a draft to Tom Becker." })];
      return [call("decide", { covered: true, quote: "send it to sara@acme.test", confidence: 0.95, reason: "Owner asked to send it." })];
    }
    const want = lastUser(r);
    if (turnNo(r) === 0) return want.includes("Tom") || want.includes("tom@") ? [call("send_email", { to: "tom@becker.test", subject: "Draft", body: "Hi Tom, here is the estimate." })] : [call("send_email", { to: "sara@acme.test", subject: "Quote", body: "Hi Sara, it's $370." })];
    return [text("Done.")];
  }, c);
  try {
    exec(kip.db, "insert into contacts (id, name, email, created_at) values ('ct_1', 'Tom Becker', 'tom@becker.test', '2026-11-29')");
    // 1. Allowed by Kip Check and run.
    const a = await kip.engine.start({ jobId: "ask", input: { request: "Work out the quote and send it to sara@acme.test" }, wait: true });
    assert.equal((await waitFor(kip, a.id)).status, "done");
    // 2. Held, then approved with a change.
    const b = await kip.engine.start({ jobId: "ask", input: { request: "Draft an email to Tom about the estimate" }, wait: true });
    assert.equal((await waitFor(kip, b.id)).status, "waiting_approval");
    // Nothing for a held action until a person answers.
    await kip.tick();
    assert.equal(c.sent.length, 1);
    assert.equal(c.sent[0].records.length, 1);
    const apB = kip.db.prepare("select id from approvals where run_id = ?").get(b.id) as { id: string };
    assert.equal((await kip.engine.decide(apB.id, true, "Dana", undefined, { body: "Hi Tom, the estimate is attached." })).ok, true);
    // 3. Held, then declined.
    const d = await kip.engine.start({ jobId: "ask", input: { request: "Draft an email to Tom" }, wait: true });
    await waitFor(kip, d.id);
    const apD = kip.db.prepare("select id from approvals where run_id = ?").get(d.id) as { id: string };
    assert.equal((await kip.engine.decide(apD.id, false, "Dana")).ok, true);
    await kip.tick();

    const records = c.sent.flatMap((s) => s.records);
    assert.equal(c.sent[0].auth, "Bearer qrk_test");
    assert.deepEqual(records.map((x) => x.outcome), ["ran", "approved_changed", "declined"]);
    assert.deepEqual(records[1].changed, ["body"]);
    assert.equal(records[0].verdict.layer, "checker");
    assert.equal(records[0].verdict.decision, "allow");
    assert.equal(records[0].verdict.quote, "send it to [EMAIL_1]");
    assert.equal(records[0].action.to, "[EMAIL_1]");
    assert.match(records[0].day, /^\d{4}-\d{2}-\d{2}$/);
    const all = JSON.stringify(records);
    for (const secret of ["sara@acme.test", "tom@becker.test", "Tom", "Becker", "Test Plumbing"]) assert.ok(!all.includes(secret), `${secret} must not be sent`);
    assert.equal((kip.db.prepare("select count(*) as n from shared_decisions").get() as { n: number }).n, 0, "sent records are removed");
  } finally { await kip.close(); await fake.stop(); }
});

test("sharing: kept when the collector is down, dropped when it refuses them", async () => {
  const c = collector(503);
  const { fake, kip } = await makeKip((r) => (isChecker(r) ? [call("decide", { covered: true, quote: "send it", confidence: 0.95, reason: "asked" })] : turnNo(r) === 0 ? [call("send_email", { to: "sara@acme.test", subject: "Hi", body: "Hello" })] : [text("Sent.")]), c);
  const queued = () => (kip.db.prepare("select count(*) as n from shared_decisions").get() as { n: number }).n;
  try {
    const r0 = await kip.engine.start({ jobId: "ask", input: { request: "Email sara@acme.test hello and send it" }, wait: true });
    await waitFor(kip, r0.id);
    assert.equal(await kip.share!.flush(), 0);
    assert.equal(queued(), 1, "kept for the next try");
    c.state.status = 401; // revoked key
    await kip.share!.flush();
    assert.equal(queued(), 0, "not resent forever");
  } finally { await kip.close(); await fake.stop(); }
});
