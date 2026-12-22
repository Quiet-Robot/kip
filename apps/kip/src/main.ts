// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// The Kip server.
//
//   npm run setup   (once: writes .env and kip.config.json)
//   npm start
//
// Add-on jobs and tools (for example a private package of ready-made jobs)
// are listed under "plugins" in the config. Each plugin is a module that
// exports `jobs` and/or `tools`, and may export `reviewer`: a Reviewer that
// takes over from the built-in one when policy.reviewer is on.
import { cmd, openBrowser } from "./cli.ts";
import { serve } from "@hono/node-server";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { createKip, createServer, loadConfig, type Job, type Reviewer, type Tool } from "@quietrobot/kip-core";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Kip needs Node.js 22.13 or newer. This is ${process.versions.node}. Get it from https://nodejs.org`);
  process.exit(1);
}
// Settings and secrets live in .env (made by `npm run setup`).
if (existsSync(".env")) process.loadEnvFile(".env");

const configPath = process.env.KIP_CONFIG ?? "./kip.config.json";
if (!existsSync(configPath)) {
  console.error(`Kip isn't set up yet. Run:  ${cmd("setup")}`);
  process.exit(1);
}
const config = loadConfig(configPath);
const password = process.env.KIP_PASSWORD;
if (!password || password.length < 8) {
  console.error("Kip needs an office password (8+ characters) in .env as KIP_PASSWORD. Run `" + cmd("setup") + "` to make one.");
  process.exit(1);
}

const jobs: Job[] = [];
const tools: Tool[] = [];
let reviewer: Reviewer | undefined;
for (const spec of config.plugins ?? []) {
  const local = resolve(spec);
  const mod = (await import(existsSync(local) ? pathToFileURL(local).href : spec)) as { jobs?: Job[]; tools?: Tool[]; reviewer?: Reviewer };
  jobs.push(...(mod.jobs ?? []));
  tools.push(...(mod.tools ?? []));
  if (mod.reviewer) reviewer = mod.reviewer;
  console.log(`  plugin ${spec}: ${mod.jobs?.length ?? 0} jobs, ${mod.tools?.length ?? 0} tools${mod.reviewer ? `, reviewer ${mod.reviewer.name}` : ""}`);
}

const kip = await createKip(config, { jobs, extraTools: tools, reviewer });
const app = createServer(kip, { password, secret: process.env.KIP_SECRET || undefined, trustProxy: process.env.KIP_TRUST_PROXY === "1", apiToken: process.env.KIP_API_TOKEN, allowedHosts: (process.env.KIP_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean), gatewaySecret: process.env.KIP_GATEWAY_SECRET || undefined, gatewayRequireBody: process.env.KIP_GATEWAY_REQUIRE_BODY === "1" });
const port = Number(process.env.PORT ?? 8484);
const hostname = process.env.HOST ?? "127.0.0.1";
serve({ fetch: app.fetch, port, hostname });

const timer = setInterval(() => kip.tick().catch((e) => console.error("schedule tick failed:", e)), 60_000);
kip.tick().catch(() => undefined);

const shown = hostname === "0.0.0.0" ? "localhost" : hostname;
openBrowser(`http://${shown === "127.0.0.1" ? "localhost" : shown}:${port}`);
console.log(`\nKip for ${config.business.name} is running.`);
console.log(`  Open:          http://${shown}:${port}  (sign in with any name and the office password)`);
const checkNote = (route: "cloud" | "local") => (kip.models.same([route, "checker"], [route, "worker"]) ? "" : `, Kip Check on ${kip.models.providerLabel(route, "checker")} ${kip.models.deciderName(route)}`);
console.log(`  Cloud model:   ${kip.models.has("cloud") ? `${kip.models.providerLabel("cloud")} ${kip.models.name("cloud")}${checkNote("cloud")}` : "off (add ANTHROPIC_API_KEY or another provider's key to .env)"}`);
console.log(`  Local model:   ${kip.models.has("local") ? `${kip.models.name("local")}${checkNote("local")}` : "off"}`);
if (kip.checker.fast) console.log(`  Kip Check:     ${kip.checker.fast.name} first${kip.checker.fastSettings.shadow ? " (watching only)" : `, then ${kip.checker.fastSettings.unsure === "person" ? "a person" : "the model above"} when it isn't sure`}`);
console.log(`  Documents:     ${config.documents ? `${config.documents} (${(kip.db.prepare("select count(*) as n from docs").get() as { n: number }).n} indexed)` : "none"}`);
console.log(`  Running code:  ${process.env.QR_API_KEY ? "Quiet Robot Sandboxes" : process.env.KIP_ALLOW_UNSAFE_LOCAL_EXEC === "1" ? "this computer (unsafe dev mode)" : "off (Kip still does math with its calculator)"}`);
console.log(`  Reviewer:      ${kip.checker.reviewer ? `${kip.checker.reviewer.name} (may approve ${kip.checker.reviewerSettings.mayApprove.join(", ") || "nothing"}${kip.checker.reviewerSettings.mayDeny ? ", may refuse high risk" : ""})` : "off"}`);
console.log(`  Integrations:  ${kip.integrations.map((i) => `${i.name} (${i.tools.length} tools)`).join(", ") || "none"}`);
if (process.env.KIP_API_TOKEN && process.env.KIP_API_TOKEN.length < 32) console.log("\n  ! KIP_API_TOKEN is shorter than 32 characters. Anyone who guesses it can start jobs as the owner. Make a new one with:  openssl rand -hex 32");
const failed = kip.audit.list({}).filter((e) => e.action === "integration.failed");
for (const f of failed) console.log(`  ! Integration ${f.detail.name} didn't start: ${f.detail.error}`);
if (!kip.models.has("cloud") && !kip.models.has("local")) console.log("\n  ! Kip needs an AI model to work, and doesn't have one yet. Open Kip and pick one on the AI model page\n    (it opens first), or try `" + cmd("demo") + "`.");
if (!process.env.QR_API_KEY && process.env.KIP_ALLOW_UNSAFE_LOCAL_EXEC === "1") {
  console.log("\n  !! KIP_ALLOW_UNSAFE_LOCAL_EXEC=1: code Kip writes runs directly on THIS computer, with no isolation");
  console.log("  !! and without asking first. Anything Kip reads (an email, a document) could steer that code.");
  console.log("  !! Use this on a developer machine only. Remove it from .env for real work.");
}
if (!process.env.KIP_SECRET) console.log("\n  ! KIP_SECRET isn't set, so everyone is signed out each time Kip restarts. `" + cmd("setup") + "` writes one to .env.");
console.log("");

const shutdown = async () => { clearInterval(timer); await kip.close(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
