// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// `npm run demo`: try Kip with no API key. A small scripted stand-in plays the
// part of Claude, so you can see Kip look things up, do the math, draft an
// email and stop for your OK. Everything else (Kip Check, approvals, data
// rules, the activity log) is the real thing. Nothing leaves this computer.
import { cmd, openBrowser } from "./cli.ts";
import { createServer as createHttp } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createKip, createServer } from "@quietrobot/kip-core";

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
type Msg = { role: string; content: unknown };
let n = 0;
const say = (text: string): Block => ({ type: "text", text });
const use = (name: string, input: unknown): Block => ({ type: "tool_use", id: `toolu_demo_${++n}`, name, input });
const textOf = (m: Msg) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };

function script(system: string, messages: Msg[]): Block[] {
  const all = messages.map(textOf).join("\n");
  // The checker: allow sending only when the owner's own words said to send.
  if (system.startsWith("You are Kip Check")) {
    const said = /send it[^"\\.]*/i.exec(textOf(messages[0]));
    if (said && all.includes("send_email")) return [use("decide", { covered: true, quote: said[0].trim(), confidence: 0.95, reason: "The owner asked Kip to send it." })];
    return [use("decide", { covered: false, quote: "", confidence: 0.3, reason: "The owner asked for a draft, not to send it." })];
  }
  const request = textOf(messages[0]);
  const turn = messages.filter((m) => m.role === "assistant").length;
  const last = textOf(messages[messages.length - 1]);
  const email = /[\w.+-]+@[\w-]+\.[\w.]+/.exec(request)?.[0];
  const name = email ? email.split("@")[0].replace(/^\w/, (c) => c.toUpperCase()) : "there";

  if (email && /quote|price|cost|charge/i.test(request)) {
    const raw = /(\d+|one|two|three|four|five)\s+(?:service\s+)?(?:calls?|visits?)/i.exec(request)?.[1]?.toLowerCase() ?? "1";
    const visits = WORDS[raw] ?? (Number(raw) || 1);
    const afterHours = /after[- ]hours|evening|weekend|night/i.test(request);
    const expr = `${visits}*185${afterHours ? " + 75" : ""}`;
    const total = visits * 185 + (afterHours ? 75 : 0);
    const amount = Math.max(total, 300);
    const body = `Hi ${name},\n\nThanks for reaching out. For ${visits} service call${visits > 1 ? "s" : ""}${afterHours ? ", one after hours" : ""}, the total comes to $${amount}${amount > total ? " (our $300 minimum)" : ""}.\n\nJust reply to this email to book a time.\n\nThanks,\nMaple Street Plumbing`;
    const msg = { to: email, subject: "Your quote from Maple Street Plumbing", body };
    switch (turn) {
      case 0: return [say("Looking up our prices."), use("search_documents", { query: "service call after-hours minimum" })];
      case 1: return [use("calculate", { expression: expr })];
      case 2: return [use("draft_email", msg)];
      case 3: return [use("send_email", msg)];
      default:
        if (/declined/i.test(last)) return [say(`The quote for ${name} is $${amount}. The email is saved as a draft in the Outbox and wasn't sent, as you decided.`)];
        return [say(`Done. I worked out the quote ($${amount}) from the price sheet and emailed it to ${email} after you approved it. You can see it in the Outbox. (The demo has no mail server, so it's marked approved rather than actually sent.)`)];
    }
  }
  if (turn === 0) return [use("search_documents", { query: request.replace(/[^\w\s]/g, " ").slice(0, 120) })];
  const lastMsg = messages[messages.length - 1].content as { type: string; content?: unknown }[];
  const result = Array.isArray(lastMsg) ? String(lastMsg.find((c) => c.type === "tool_result")?.content ?? "") : "";
  const found = result.startsWith("1. ") ? result.split("\n\n")[0].split("\n").slice(1).join(" ").replace(/[«»]/g, "") : "";
  return [say(found ? `Here's what I found in your documents: ${found.trim()}` : "I couldn't find that in your documents. In the demo, try asking about prices or the cancellation policy.")];
}

const fake = createHttp((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const b = JSON.parse(body || "{}");
    const system = typeof b.system === "string" ? b.system : (b.system ?? []).map((s: { text: string }) => s.text).join("\n");
    const content = script(system, b.messages ?? []);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: `msg_demo_${++n}`, type: "message", role: "assistant", model: "kip-demo (scripted)", content,
      stop_reason: content.some((c) => c.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } }));
  });
});
await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
const modelUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

// A fresh, throwaway workspace every time.
const dir = mkdtempSync(join(tmpdir(), "kip-demo-"));
mkdirSync(join(dir, "documents"));
writeFileSync(join(dir, "documents", "price-sheet.md"), "# Price sheet 2026\nStandard service call: $185 per visit. After-hours surcharge: $75 flat. Minimum charge: $300.\n");
writeFileSync(join(dir, "documents", "policies.md"), "# Policies\nCancellations less than 24 hours before the appointment are charged 50%. We guarantee our work for 12 months.\n");

const kip = await createKip({
  business: { name: "Maple Street Plumbing" },
  dataDir: dir,
  documents: join(dir, "documents"),
  models: { cloud: { baseURL: modelUrl, apiKey: "demo", model: "kip-demo (scripted)" } },
  demo: true,
});
const password = "kip-demo";
const port = Number(process.env.PORT ?? 8484);
serve({ fetch: createServer(kip, { password }).fetch, port, hostname: "127.0.0.1" });

console.log(`
Kip demo is running (scripted answers, no API key needed, nothing leaves this computer).

  Open:      http://localhost:${port}
  Sign in:   any name, password  ${password}
  Try:       Ask Kip > "Work out a quote for sara@example.com: two service calls, one after hours. Draft the email."
             Then approve or decline the email Kip wants to send.

Press Ctrl+C to stop. Run \`${cmd("setup")}\` when you're ready to use Kip for real.
`);
openBrowser(`http://localhost:${port}`);
const stop = async () => { await kip.close(); fake.close(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
