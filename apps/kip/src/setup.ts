// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// First-time setup: `npm run setup`. Asks a few questions and writes .env
// (secrets) and kip.config.json (everything else). Safe to run again: it keeps
// what you already have unless you change it.
import { cmd } from "./cli.ts";
import { createInterface } from "node:readline/promises";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { parseEnv } from "node:util";
import { PRESETS, providerId } from "@quietrobot/kip-core";

const interactive = process.stdin.isTTY;
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
const env: Record<string, string | undefined> = existsSync(".env") ? { ...parseEnv(readFileSync(".env", "utf8")) } : {};
const cfg = existsSync("kip.config.json") ? JSON.parse(readFileSync("kip.config.json", "utf8")) : null;

async function ask(question: string, current = "", secret = false): Promise<string> {
  if (!rl) return current;
  const shown = current ? (secret ? " [keep current]" : ` [${current}]`) : "";
  const a = (await rl.question(`${question}${shown}: `)).trim();
  return a || current;
}

/** Kip can't work without an AI model, so its key and name can't be left for later. */
async function required(question: string, current = "", secret = false): Promise<string> {
  for (;;) {
    const a = await ask(question, current, secret);
    if (a || !rl) return a;
    console.log("  Kip needs this to work. You can change it later on Kip's AI model page.");
  }
}

console.log("\nLet's set up Kip. Press Enter to accept the value in [brackets].");
console.log("First, the AI: Kip can't do any work without one.\n");

// ---- which AI model ----
// Claude is the default. Any provider in docs/MODELS.md works; this asks for the common ones.
const LOCAL = ["ollama", "vllm", "llamacpp", "lmstudio"];
const was = cfg?.models?.cloud?.provider ?? (cfg?.models?.local && !cfg?.models?.cloud ? cfg.models.local.provider ?? "local" : "claude");
console.log("\nWhich AI should Kip think with?");
console.log("  claude      Claude, from Anthropic (recommended)");
console.log("  grok        Grok, from xAI");
console.log("  openai      OpenAI's models");
console.log("  groq, openrouter, gemini, mistral, deepseek, together");
console.log("  ollama, vllm, llamacpp, lmstudio   a model running on this computer (nothing leaves it)");
let provider = (await ask("AI provider", was)).toLowerCase();
if (provider === "local") provider = "ollama";
const id = providerId(provider);
if (!id || id === "openai-compatible") {
  console.log(`  I don't know "${provider}", so I'll use Claude. docs/MODELS.md shows how to add any other provider by hand.`);
  provider = "claude";
}
const preset = id && id in PRESETS ? PRESETS[id] : undefined;
let apiKey = "", keyEnv = "ANTHROPIC_API_KEY", modelName = "";
if (providerId(provider) === "anthropic") {
  console.log("\nGet a Claude API key at https://console.anthropic.com (Settings > API keys).");
  apiKey = await required("Claude API key (starts with sk-ant-)", env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY ?? "", true);
} else if (preset?.keyEnv) {
  keyEnv = preset.keyEnv;
  apiKey = await required(`\n${preset.label} API key`, env[keyEnv] ?? process.env[keyEnv] ?? "", true);
  modelName = await required(`Model name, as ${preset.label} lists it`, cfg?.models?.cloud?.model ?? "");
} else if (preset) {
  keyEnv = "";
  modelName = await required(`\nModel name, as ${preset.label} lists it (for example the name you pulled)`, cfg?.models?.local?.model ?? "");
}

const business = await ask("Your business name", cfg?.business?.name ?? process.env.KIP_BUSINESS ?? "My Business");

let password = await ask("Office password for signing in to Kip (8+ characters, leave blank to make one)", env.KIP_PASSWORD ?? "", true);
let madePassword = false;
if (password.length < 8) {
  if (password) console.log("  That's shorter than 8 characters, so I made one for you.");
  password = randomBytes(9).toString("base64url");
  madePassword = true;
}

const documents = await ask("\nFolder with your documents (price sheets, policies, FAQs)", cfg?.documents ?? "./documents");
const hasPlugins = (cfg?.integrations ?? []).some((i: { use?: string }) => i.use);
const plugins = /^y/i.test(await ask("Turn on the free plugins for spreadsheets, documents and invoices? (y/n)", cfg && !hasPlugins ? "n" : "y"));
rl?.close();

// ---- .env: secrets and machine settings ----
const out: Record<string, string> = {
  ...Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)) as Record<string, string>,
  KIP_PASSWORD: password,
  KIP_SECRET: env.KIP_SECRET || randomBytes(24).toString("base64url"),
  ...(keyEnv ? { [keyEnv]: apiKey } : {}),
};
out.PORT ||= "8484";
out.HOST ||= "127.0.0.1";
const lines = [
  "# Kip settings. Keep this file private: it holds your passwords and keys.",
  ...Object.entries(out).map(([k, v]) => `${k}=${/[\s#"']/.test(v) ? JSON.stringify(v) : v}`),
  "",
  "# Optional:",
  ...["ANTHROPIC_API_KEY", "XAI_API_KEY", "OPENAI_API_KEY", "KIP_LOCAL_MODEL_URL", "KIP_LOCAL_MODEL", "QR_API_KEY", "QR_BASE_URL", "KIP_API_TOKEN"].filter((k) => !(k in out)).map((k) => `# ${k}=`),
];
writeFileSync(".env", lines.join("\n") + "\n", { mode: 0o600 });
try { chmodSync(".env", 0o600); } catch { /* not supported on this system */ }

// ---- kip.config.json: everything that isn't secret ----
const config = cfg ?? {
  dataDir: "./data",
  models: { cloud: { model: "claude-haiku-5-5", deciderModel: "claude-haiku-5-5", effort: "high", checkerEffort: "medium" } },
  policy: { ownerRules: [] },
  webhooks: {},
  schedules: [],
  plugins: [],
  integrations: [],
};
config.business = { ...(config.business ?? {}), name: business };
if (providerId(provider) !== providerId(was) || !cfg) {
  if (providerId(provider) === "anthropic") config.models = { ...(config.models ?? {}), cloud: { model: "claude-haiku-5-5", deciderModel: "claude-haiku-5-5", effort: "high", checkerEffort: "medium" } };
  else if (LOCAL.includes(providerId(provider)!)) config.models = { local: { provider: providerId(provider), model: modelName || "set-your-model-name" } };
  else config.models = { ...(config.models ?? {}), cloud: { provider: providerId(provider), model: modelName || "set-your-model-name" } };
} else if (modelName) {
  const route = LOCAL.includes(providerId(provider)!) ? "local" : "cloud";
  config.models[route] = { ...(config.models[route] ?? {}), model: modelName };
}
config.documents = documents;
// Free plugins: each works in its own folder, and anything that changes a file asks first.
// Email and calendar need passwords; docs/PLUGINS.md shows how to add them.
if (plugins) {
  config.integrations ??= [];
  const add = (entry: { name: string; use: string; env: Record<string, string> }) => {
    if (!config.integrations.some((i: { name: string; use?: string }) => i.name === entry.name || i.use === entry.use)) config.integrations.push(entry);
  };
  add({ name: "sheets", use: "spreadsheets", env: { SHEETS_FOLDER: "./spreadsheets" } });
  add({ name: "documents", use: "documents", env: { DOCUMENTS_FOLDER: documents } });
  add({ name: "invoices", use: "invoices", env: { INVOICES_FOLDER: "./invoices", BUSINESS_NAME: business } });
}
writeFileSync("kip.config.json", JSON.stringify({ business: config.business, ...config }, null, 2) + "\n", { mode: 0o600 });
try { chmodSync("kip.config.json", 0o600); } catch { /* not supported on this system */ }

// ---- documents folder with one example so the first question has an answer ----
if (!existsSync(documents)) {
  mkdirSync(documents, { recursive: true });
  writeFileSync(`${documents}/example-price-sheet.md`, `# Example price sheet (delete me)

This is a sample so you can try Kip right away. Replace it with your own price
sheets, policies, contracts and FAQs (PDF, Word, text, Markdown, CSV or HTML).

- Standard service call: $185 per visit
- After-hours surcharge: $75 flat
- Minimum charge: $300
- Cancellations less than 24 hours ahead are charged 50%.
`);
}

console.log(`
Done. Kip is set up for ${business}.
${madePassword ? `\n  Your office password is:  ${password}\n  (It's saved in .env. Share it only with people who should use Kip.)\n` : ""}${apiKey || !keyEnv ? "" : `\n  ! No API key yet, so Kip can't work: add ${keyEnv} to .env, or pick a model on Kip's AI model page when it opens.\n`}${modelName || providerId(provider) === "anthropic" ? "" : "\n  ! No model name yet, so Kip can't work: pick one on Kip's AI model page when it opens.\n"}
${plugins ? "Spreadsheets, documents and invoices are on. Put your Excel and CSV files in ./spreadsheets.\nTo connect email or a calendar, see docs/PLUGINS.md.\n" : ""}
Start Kip with:   ${cmd("start")}
`);
