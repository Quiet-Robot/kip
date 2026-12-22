// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The AI model page's settings: which provider and model does the work,
// which answers Kip Check, and their API keys.
//
// Keys are saved in Kip's database encrypted (AES-256-GCM) with a key made
// from KIP_SECRET in .env, and are never shown again or sent to the browser.
// Someone who copies the database without .env can't read them. Someone who
// has both files can, as with any app that must use a key it stores.
//
// A choice saved here replaces `models` in kip.config.json, except that a
// local model in the config file for private data is kept when the saved
// main model is a hosted one.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { now, one, run, type Db } from "./db.ts";
import { Models, type ModelConfig, type RouteConfig } from "./models.ts";
import { PRESETS, ProviderError, isLocalURL, keyEnvName, providerId, type BackendConfig } from "./providers.ts";

/** One role's choice. */
export interface ModelChoice {
  /** "anthropic", a preset name or "openai-compatible". */
  provider: string;
  model: string;
  /** For a model on this computer or another server. Presets fill it in. */
  baseURL?: string;
}

export interface SavedModels {
  worker: ModelChoice;
  /** Kip Check's model; absent means the same as the worker's. */
  checker?: ModelChoice;
  savedBy: string;
  savedAt: string;
}

/** The providers on the AI model page, in order. */
export const PICKER_PROVIDERS: { id: string; label: string; local?: boolean; needsKey: boolean; keyHelp?: string }[] = [
  { id: "anthropic", label: "Claude (Anthropic)", needsKey: true, keyHelp: "console.anthropic.com, Settings > API keys" },
  { id: "openai", label: "OpenAI", needsKey: true, keyHelp: "platform.openai.com, API keys" },
  { id: "xai", label: "Grok (xAI)", needsKey: true, keyHelp: "console.x.ai, API keys" },
  { id: "gemini", label: "Google Gemini", needsKey: true, keyHelp: "aistudio.google.com, Get API key" },
  { id: "groq", label: "Groq", needsKey: true, keyHelp: "console.groq.com, API keys" },
  { id: "openrouter", label: "OpenRouter", needsKey: true, keyHelp: "openrouter.ai, Keys" },
  { id: "mistral", label: "Mistral", needsKey: true, keyHelp: "console.mistral.ai, API keys" },
  { id: "deepseek", label: "DeepSeek", needsKey: true, keyHelp: "platform.deepseek.com, API keys" },
  { id: "together", label: "Together AI", needsKey: true, keyHelp: "api.together.ai, API keys" },
  { id: "ollama", label: "Ollama, on this computer", local: true, needsKey: false },
  { id: "lmstudio", label: "LM Studio, on this computer", local: true, needsKey: false },
  { id: "vllm", label: "vLLM, on this computer or your network", local: true, needsKey: false },
  { id: "llamacpp", label: "llama.cpp server, on this computer or your network", local: true, needsKey: false },
  { id: "openai-compatible", label: "Another server (OpenAI-compatible)", needsKey: false },
];

/** Models to pick first when the provider lists them. Only ever a suggestion. */
const SUGGESTED: Record<string, string[]> = {
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5"],
  openai: ["gpt-5-mini", "gpt-5", "gpt-4.1-mini"],
  xai: ["grok-4-fast", "grok-4"],
  gemini: ["gemini-2.5-flash", "gemini-2.5-pro"],
  groq: ["openai/gpt-oss-120b", "llama-3.3-70b-versatile"],
  openrouter: ["anthropic/claude-haiku-5-5", "openai/gpt-5-mini"],
  mistral: ["mistral-medium-latest", "mistral-small-latest"],
  deepseek: ["deepseek-chat"],
};

export function suggestedModel(provider: string, listed: string[]): string | undefined {
  return (SUGGESTED[provider] ?? []).find((m) => listed.includes(m)) ?? listed[0];
}

/**
 * Is this choice served from this computer or its network? Decided from the
 * address that will be called, never from the provider's name alone.
 */
export function isLocalProvider(provider: string, baseURL?: string) {
  const id = providerId(provider);
  if (id && id in PRESETS) return PRESETS[id].where === "local" && isLocalURL(baseURL || PRESETS[id].baseURL);
  return id === "openai-compatible" && !!baseURL && isLocalURL(baseURL);
}

const trimSlash = (u: string) => u.replace(/\/+$/, "");

/** The address a choice calls: its own, or the provider's usual one ("" for Anthropic's own). */
export function addressOf(c: Pick<ModelChoice, "provider" | "baseURL">) {
  const id = providerId(c.provider);
  return trimSlash(c.baseURL || (id && id in PRESETS ? PRESETS[id].baseURL : ""));
}

/**
 * Which saved key a choice uses. A key belongs to the address it was saved
 * for: the provider's usual address uses the provider's name, and any other
 * address has a key of its own (provider@address), which has to be typed
 * again. A saved key is never sent somewhere it was not saved for.
 */
export function keyName(c: ModelChoice) {
  const id = providerId(c.provider) ?? c.provider;
  if (id === "openai-compatible") return `openai-compatible@${c.baseURL ?? ""}`;
  const own = id in PRESETS ? trimSlash(PRESETS[id].baseURL) : "";
  const base = trimSlash(c.baseURL ?? "");
  return base && base !== own ? `${id}@${base}` : id;
}

/**
 * Addresses Kip never calls, whatever the provider: the link-local range
 * (where cloud machines answer with their own credentials) and the names
 * cloud providers give that service. Local models are not affected.
 */
export function refusedAddress(url: string): string | null {
  let h: string;
  try { h = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch { return null; }
  if (/^169\.254\./.test(h) || /^fe[89ab][0-9a-f]:/.test(h) || h === "fd00:ec2::254" || h === "metadata.google.internal" || h === "metadata" || h === "instance-data") {
    return "Kip doesn't connect to that kind of address. Use the address of the AI provider or of your own server.";
  }
  return null;
}

// ---------- encrypted keys ----------

export class KeyStore {
  private key: Buffer | null;
  constructor(private db: Db, secret: string | undefined) {
    run(db, "create table if not exists secrets (name text primary key, value text not null, updated_at text not null)");
    this.key = secret ? Buffer.from(hkdfSync("sha256", secret, "kip-model-keys", "AI provider keys", 32)) : null;
  }
  /** False when KIP_SECRET isn't set, so keys can't be kept across restarts. */
  get ready() { return !!this.key; }

  set(name: string, value: string) {
    if (!this.key) throw new Error("Kip needs KIP_SECRET in .env to save keys. Run kip setup, which makes one.");
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    c.setAAD(Buffer.from(name));
    const enc = Buffer.concat([c.update(value, "utf8"), c.final()]);
    run(this.db, "insert into secrets (name, value, updated_at) values (?,?,?) on conflict(name) do update set value = excluded.value, updated_at = excluded.updated_at",
      name, `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${enc.toString("base64url")}`, now());
  }
  /** The key, or null when there is none or it can't be read (KIP_SECRET changed). */
  get(name: string): string | null {
    const row = one<{ value: string }>(this.db, "select value from secrets where name = ?", name);
    if (!row || !this.key) return null;
    const [v, iv, tag, enc] = row.value.split(".");
    if (v !== "v1" || !iv || !tag || !enc) return null;
    try {
      const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
      d.setAAD(Buffer.from(name));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([d.update(Buffer.from(enc, "base64url")), d.final()]).toString("utf8");
    } catch { return null; }
  }
  has(name: string) { return !!one(this.db, "select 1 from secrets where name = ?", name); }
  /** The last four characters, to tell keys apart. Nothing more is ever shown. */
  hint(name: string) { const k = this.get(name); return k && k.length > 12 ? `…${k.slice(-4)}` : k ? "saved" : null; }
}

// ---------- saved choice ----------

export function loadSaved(db: Db): SavedModels | null {
  run(db, "create table if not exists settings (key text primary key, value text not null, updated_at text not null)");
  const row = one<{ value: string }>(db, "select value from settings where key = 'models'");
  if (!row) return null;
  try { return JSON.parse(row.value) as SavedModels; } catch { return null; }
}

export function storeSaved(db: Db, s: SavedModels) {
  run(db, "create table if not exists settings (key text primary key, value text not null, updated_at text not null)");
  run(db, "insert into settings (key, value, updated_at) values ('models', ?, ?) on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at", JSON.stringify(s), now());
}

function backend(c: ModelChoice, key: string | null): BackendConfig {
  return { provider: c.provider, model: c.model, ...(c.baseURL ? { baseURL: c.baseURL } : {}), ...(key ? { apiKey: key } : {}) };
}

/**
 * The model settings Kip runs with, from the saved choice and its keys. The
 * config file's local model for private data is kept when the main model is
 * hosted; Claude-only settings (effort) carry over when the main model is Claude.
 */
export function toModelConfig(s: Pick<SavedModels, "worker" | "checker">, keyOf: (c: ModelChoice) => string | null, fromFile: ModelConfig = {}): ModelConfig {
  const local = isLocalProvider(s.worker.provider, s.worker.baseURL);
  const route: RouteConfig = { ...backend(s.worker, keyOf(s.worker)) };
  if (providerId(s.worker.provider) === "anthropic" && fromFile.cloud && (providerId(fromFile.cloud.provider) ?? "anthropic") === "anthropic") {
    for (const k of ["effort", "checkerEffort"] as const) if (fromFile.cloud[k]) route[k] = fromFile.cloud[k] as never;
  }
  if (s.checker) {
    const same = providerId(s.checker.provider) === providerId(s.worker.provider) && (s.checker.baseURL ?? "") === (s.worker.baseURL ?? "");
    if (same) route.deciderModel = s.checker.model;
    else route.checker = backend(s.checker, keyOf(s.checker));
  } else {
    route.deciderModel = s.worker.model;
  }
  if (local) return { local: route as RouteConfig & { model: string } };
  return { cloud: route, ...(fromFile.local ? { local: fromFile.local } : {}) };
}

// ---------- talking to a provider before it's saved ----------

const NOT_CHAT = /embed|tts|whisper|dall-e|image|audio|transcri|moderation|realtime|speech|rerank|vision-preview|search|guard|-instruct$|babbage|davinci/i;

/** The models a provider offers for chat, sorted. Throws a ProviderError on failure. */
export async function listModels(c: Omit<ModelChoice, "model">, key: string | null, fetcher: typeof fetch = fetch): Promise<string[]> {
  const id = providerId(c.provider);
  if (!id) throw new ProviderError("unknown provider", undefined, "shape");
  const refused = c.baseURL ? refusedAddress(c.baseURL) : null;
  if (refused) throw new ProviderError(refused, undefined, "shape");
  let ids: string[];
  if (id === "anthropic") {
    const client = new Anthropic({ apiKey: key ?? undefined, ...(c.baseURL ? { baseURL: c.baseURL } : {}), maxRetries: 1, timeout: 20_000, fetch: fetcher });
    try {
      const page = await client.models.list({ limit: 100 });
      ids = page.data.map((m) => m.id);
    } catch (err) {
      const e = err as { status?: number; message?: string };
      throw new ProviderError(e.message ?? String(err), e.status, err instanceof Anthropic.APIConnectionError ? "network" : "http");
    }
  } else {
    const base = (c.baseURL ?? PRESETS[id]?.baseURL ?? "").replace(/\/+$/, "");
    if (!base) throw new ProviderError("no address", undefined, "shape");
    let res: Response;
    try {
      res = await fetcher(`${base}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(20_000), redirect: "error" });
    } catch (err) {
      throw new ProviderError((err as Error).message, undefined, (err as Error).name === "TimeoutError" ? "timeout" : "network");
    }
    if (!res.ok) throw new ProviderError((await res.text().catch(() => "")).slice(0, 200) || res.statusText, res.status);
    const body = (await res.json().catch(() => null)) as { data?: { id?: unknown }[]; models?: { id?: unknown; name?: unknown }[] } | null;
    const rows = body?.data ?? body?.models ?? [];
    ids = rows.map((m) => String(m.id ?? (m as { name?: unknown }).name ?? "")).map((s) => s.replace(/^models\//, ""));
  }
  return [...new Set(ids.filter((m) => m && m.length <= 200 && !NOT_CHAT.test(m)))].sort();
}

const OK_TOOL = {
  name: "report_ready",
  description: "Report that you are ready to work.",
  input_schema: { type: "object" as const, properties: { ready: { type: "boolean", description: "true" } }, required: ["ready"], additionalProperties: false },
};

export interface TestResult { ok: boolean; tools: boolean; ms: number; model?: string; message: string }

/**
 * A real call to one model: a tiny question it must answer by calling a
 * tool, the way Kip and Kip Check work. Never throws.
 */
export async function testModel(c: ModelChoice, key: string | null, route: "cloud" | "local"): Promise<TestResult> {
  let models: Models;
  const refused = c.baseURL ? refusedAddress(c.baseURL) : null;
  if (refused) return { ok: false, tools: false, ms: 0, message: refused };
  try {
    const rc: RouteConfig = { ...backend(c, key), deciderModel: c.model };
    models = new Models(route === "local" ? { local: rc as RouteConfig & { model: string } } : { cloud: rc }, {});
  } catch (err) {
    return { ok: false, tools: false, ms: 0, message: (err as Error).message };
  }
  try {
    const t = await models.turn(route, {
      system: "You are checking a connection. Answer by calling the report_ready tool with ready set to true.",
      messages: [{ role: "user", content: "Are you ready?" }],
      tools: [OK_TOOL],
      maxTokens: 200,
      effort: "low",
      decideTool: OK_TOOL.name,
      role: "checker",
    });
    const called = t.content.some((b) => b.type === "tool_use" && b.name === OK_TOOL.name);
    return called
      ? { ok: true, tools: true, ms: t.ms, model: t.model, message: `${t.model} answered in ${t.ms < 1000 ? "under a second" : `${(t.ms / 1000).toFixed(1)} seconds`} and used tools the way Kip needs.` }
      : { ok: false, tools: false, ms: t.ms, model: t.model, message: `${t.model} answered, but didn't use tools. Kip needs a model that supports tool calling (also called function calling). Pick another model.` };
  } catch (err) {
    return { ok: false, tools: false, ms: 0, message: (err as Error).message };
  }
}

/** For the audit log: which key was used, without the key. */
export const keyFingerprint = (k: string | null) => (k ? createHash("sha256").update(k).digest("hex").slice(0, 8) : null);

export { keyEnvName };
