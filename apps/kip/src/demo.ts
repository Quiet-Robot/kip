// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// `kip demo` (or `npm run demo`): try Kip with sample documents for a made-up
// plumbing business, in a throwaway workspace.
//
// With a Claude API key (ANTHROPIC_API_KEY in the environment or in .env), the
// demo uses Claude, with the small, fast Haiku model by default, so you see
// the real thing. Without one, a scripted stand-in plays the part of Claude.
// It handles greetings, questions about the sample documents and quotes.
// Either way, everything else (Kip Check, approvals, data rules, the activity
// log) is the real Kip, and emails only ever go to the Outbox.
//
// KIP_DEMO_MODEL picks another Claude model; KIP_DEMO_SCRIPTED=1 forces the
// scripted stand-in even when a key is set.
import { cmd, openBrowser } from "./cli.ts";
import { randomBytes } from "node:crypto";
import { createServer as createHttp } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createKip, createServer, type KipConfig } from "@quietrobot/kip-core";

if (existsSync(".env")) process.loadEnvFile(".env");
const hasKey = !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const live = hasKey && process.env.KIP_DEMO_SCRIPTED !== "1";
const liveModel = process.env.KIP_DEMO_MODEL || "claude-haiku-5-5";
const BUSINESS = "Maple Street Plumbing";

// ---------------- the sample business ----------------

const DOCS: Record<string, string> = {
  "price-sheet.md": `# Price sheet 2026
Standard service call: $185 per visit, includes the first hour of labor.
Extra labor: $95 per hour after the first hour.
After-hours surcharge: $75 flat (evenings after 6 PM, weekends and holidays).
Minimum charge: $300 per job.
Clogged toilet: $185 to $250 (most are cleared in one service call with a closet auger).
Clogged sink or tub drain: $185 to $275.
Main sewer line clog: $350 to $600, camera inspection $225 extra.
Leaky faucet repair: $185 to $240; new faucet installed $320 plus the faucet.
Running toilet repair: $185 to $230.
Garbage disposal replacement: $380 plus the unit.
Water heater replacement (40 or 50 gallon gas tank): $1,850 to $2,400 installed, haul-away included.
Tankless water heater installed: $3,800 to $5,200.
Sump pump replacement: $650 to $900.
Burst pipe emergency repair: from $450, after-hours surcharge applies at night.
Free estimates for jobs over $1,000.`,
  "hours-and-service-area.md": `# Hours and service area
Office hours: Monday to Friday 7 AM to 6 PM, Saturday 8 AM to 2 PM. Closed Sunday.
Emergency service: 24 hours a day, 7 days a week, after-hours surcharge applies.
Phone: (317) 555-0142. Email: office@maplestreetplumbing.example
Service area: Indianapolis, Carmel, Fishers, Greenwood, Noblesville and Zionsville.
Trip charge outside the service area: $45.
We usually arrive within 2 hours for emergencies and offer same-day or next-day appointments.`,
  "policies.md": `# Policies
Cancellations less than 24 hours before the appointment are charged 50% of the service call.
Warranty: we guarantee our labor for 12 months; parts carry the manufacturer's warranty.
Payment: cash, check, and all major cards. Payment is due when the job is done.
Financing is available for water heaters and jobs over $1,500.
Licensed and insured plumbers. Every technician passes a background check.
Discounts: 10% off for seniors and military veterans.`,
  "faq.md": `# Frequently asked questions
Do you charge for estimates? Estimates are free for jobs over $1,000; smaller jobs are quoted on the service call.
How long does a water heater replacement take? Usually 3 to 4 hours.
Can I use a chemical drain cleaner first? We'd rather you didn't: it can damage older pipes and is dangerous for our technicians.
What should I do if a pipe bursts? Turn off the main water valve, then call our emergency line.
Do you work on commercial buildings? Yes, restaurants, offices and apartment buildings.`,
};

// ---------------- the scripted stand-in ----------------

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
type Msg = { role: string; content: unknown };
let n = 0;
const say = (text: string): Block => ({ type: "text", text });
const use = (name: string, input: unknown): Block => ({ type: "tool_use", id: `toolu_demo_${++n}`, name, input });
const textOf = (m: Msg) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const STOP = new Set("a an and are at be can could do does for from have how i if in is it its me much my of on or our please tell the to we what when where which who will with would you your about cost costs price prices charge work works offer get give need know".split(" "));
const keywords = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !STOP.has(w));
const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "");

/** The lines of the sample documents that best match the question. */
function bestLines(question: string, max = 2): { file: string; line: string }[] {
  const want = new Set(keywords(question).map(stem));
  if (!want.size) return [];
  const scored: { file: string; line: string; score: number }[] = [];
  for (const [file, body] of Object.entries(DOCS)) {
    for (const line of body.split("\n").slice(1)) {
      const have = new Set(keywords(line).map(stem));
      const score = [...want].filter((w) => have.has(w)).length;
      if (score) scored.push({ file, line, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0]?.score ?? 0;
  return scored.filter((s) => s.score === top).slice(0, max);
}

const INTRO = `I'm Kip, the office helper for ${BUSINESS}. In this scripted demo I can:
• answer questions from the business's documents: prices (clogged toilets, drains, water heaters…), hours, service area, payment, warranty and cancellations
• work out a quote and draft the email, then wait for your OK before anything is sent

Try: "How much is a new water heater?", "Do you work in Carmel?" or "Work out a quote for sara@example.com: two service calls, one after hours. Draft the email."

(The scripted demo only knows a few things. Add a Claude API key to try the real Kip.)`;

function script(system: string, messages: Msg[]): Block[] {
  const all = messages.map(textOf).join("\n");
  // The checker: allow sending only when the owner's own words said to send.
  if (system.startsWith("You are Kip Check")) {
    const said = /send it[^"\\.]*/i.exec(textOf(messages[0]));
    if (said && all.includes("send_email")) return [use("decide", { covered: true, quote: said[0].trim(), confidence: 0.95, reason: "The owner asked Kip to send it." })];
    return [use("decide", { covered: false, quote: "", confidence: 0.3, reason: "The owner asked for a draft, not to send it." })];
  }
  const request = textOf(messages[0]).replace(/^.*?(?:<owner_message[^>]*>|Request:)\s*/is, "");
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
    const body = `Hi ${name},\n\nThanks for reaching out. For ${visits} service call${visits > 1 ? "s" : ""}${afterHours ? ", one after hours" : ""}, the total comes to $${amount}${amount > total ? " (our $300 minimum)" : ""}.\n\nJust reply to this email to book a time.\n\nThanks,\n${BUSINESS}`;
    const msg = { to: email, subject: `Your quote from ${BUSINESS}`, body };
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

  const words = request.toLowerCase().trim();
  if (/^(hi|hello|hey|yo|good (morning|afternoon|evening)|howdy|how are you|how's it going|what's up|sup)\b/.test(words) && keywords(words).filter((w) => !/^(hi|hello|hey|yo|good|morning|afternoon|evening|howdy|going|up|sup|kip|there)$/.test(w)).length === 0) {
    return [say(`${/how are you|how's it going/.test(words) ? "Hi! I'm doing well, thanks for asking." : "Hi there!"}\n\n${INTRO}`)];
  }
  if (/what (can|do) you (do|know)|who are you\b|what are you\b|^help\b|how does this work|what is kip/.test(words)) return [say(INTRO)];

  // A question: look it up in the documents, then answer from what was found.
  if (turn === 0) return [use("search_documents", { query: keywords(request).join(" ") || request.slice(0, 120) })];
  const hits = bestLines(request);
  if (!hits.length || /No matching documents/.test(last)) {
    return [say(`I couldn't find that in ${BUSINESS}'s documents. The scripted demo can answer questions about prices, hours, the service area, payment, warranty and cancellations, or work out a quote. With a Claude API key, Kip can handle much more.`)];
  }
  return [say(hits.map((h) => `${h.line} (from ${h.file})`).join("\n"))];
}

// ---------------- start it ----------------

let fake: ReturnType<typeof createHttp> | undefined;
let models: KipConfig["models"];
if (live) {
  models = { cloud: { model: liveModel } };
} else {
  fake = createHttp((req, res) => {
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
  await new Promise<void>((r) => fake!.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  models = { cloud: { baseURL: url, apiKey: "demo", model: "kip-demo (scripted)", deciderModel: "kip-demo (scripted)" } };
}

// A fresh, throwaway workspace every time.
const dir = mkdtempSync(join(tmpdir(), "kip-demo-"));
mkdirSync(join(dir, "documents"));
for (const [file, body] of Object.entries(DOCS)) writeFileSync(join(dir, "documents", file), body + "\n");

const kip = await createKip({
  business: { name: BUSINESS },
  dataDir: dir,
  documents: join(dir, "documents"),
  models,
  demo: live ? "live" : "scripted",
});
// Different at every start, so a web page that reaches this demo can't sign in with a published password.
const password = process.env.KIP_DEMO_PASSWORD || randomBytes(6).toString("base64url");
const port = Number(process.env.PORT ?? 8484);
serve({ fetch: createServer(kip, { password, apiToken: process.env.KIP_API_TOKEN || undefined }).fetch, port, hostname: "127.0.0.1" });

const how = live
  ? `Kip demo is running with Claude (${liveModel}), using your API key. Emails only go to the Outbox.`
  : `Kip demo is running in scripted mode: a simple script plays the part of the AI, so it
only knows greetings, the sample documents and quotes. Nothing leaves this computer.
To try it with Claude, add ANTHROPIC_API_KEY=your-key to the .env file in this folder
and run the demo again.`;
console.log(`
${how}

  Open:      http://localhost:${port}
  Sign in:   any name, password  ${password}
  Try:       Ask Kip > "How much does it cost to fix a clogged toilet?"
             Ask Kip > "Work out a quote for sara@example.com: two service calls, one after hours. Draft the email."
             Then approve or decline the email Kip wants to send.

Press Ctrl+C to stop. Run \`${cmd("setup")}\` when you're ready to use Kip for real.
`);
openBrowser(`http://localhost:${port}`);
const stop = async () => { await kip.close(); fake?.close(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
