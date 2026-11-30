// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Model providers other than Anthropic.
//
// Kip keeps every conversation in one shape (Anthropic Messages content
// blocks: text, tool_use, tool_result). This file speaks the OpenAI Chat
// Completions format, which xAI (Grok), OpenAI, Groq, OpenRouter, Together,
// DeepSeek, Mistral, Google Gemini and local servers (Ollama, vLLM,
// llama.cpp, LM Studio) all accept, and translates to and from Kip's shape.
//
// Nothing here decides what is safe. Kip Check's rules, grounding check,
// quote check and "unsure means ask" all run in code on whatever comes back,
// so a weaker or stranger model can only make Kip ask a person more often,
// never let more through. A reply that is missing, wrong-shaped or not JSON
// reaches Kip Check as "no clear answer", which asks a person.
//
// Plain fetch, no extra dependency.
import type Anthropic from "@anthropic-ai/sdk";
import type { Route, ToolSpec, TurnRequest, Turn } from "./models.ts";

export interface Preset {
  /** Shown to people, e.g. in "xAI Grok didn't accept the API key". */
  label: string;
  baseURL: string;
  /** The .env variable that holds the key. None for servers on this machine. */
  keyEnv?: string;
  /** "local" when the server runs on this machine; such a preset may serve the local route. */
  where: Route;
  /** OpenAI's own API wants max_completion_tokens; most others take max_tokens. */
  maxTokensField?: "max_tokens" | "max_completion_tokens";
}

export const PRESETS: Record<string, Preset> = {
  openai: { label: "OpenAI", baseURL: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY", where: "cloud", maxTokensField: "max_completion_tokens" },
  xai: { label: "xAI Grok", baseURL: "https://api.x.ai/v1", keyEnv: "XAI_API_KEY", where: "cloud" },
  groq: { label: "Groq", baseURL: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY", where: "cloud" },
  openrouter: { label: "OpenRouter", baseURL: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY", where: "cloud" },
  together: { label: "Together AI", baseURL: "https://api.together.xyz/v1", keyEnv: "TOGETHER_API_KEY", where: "cloud" },
  deepseek: { label: "DeepSeek", baseURL: "https://api.deepseek.com/v1", keyEnv: "DEEPSEEK_API_KEY", where: "cloud" },
  mistral: { label: "Mistral", baseURL: "https://api.mistral.ai/v1", keyEnv: "MISTRAL_API_KEY", where: "cloud" },
  gemini: { label: "Google Gemini", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", keyEnv: "GEMINI_API_KEY", where: "cloud" },
  ollama: { label: "Ollama", baseURL: "http://localhost:11434/v1", where: "local" },
  vllm: { label: "vLLM", baseURL: "http://localhost:8000/v1", where: "local" },
  llamacpp: { label: "llama.cpp", baseURL: "http://localhost:8080/v1", where: "local" },
  lmstudio: { label: "LM Studio", baseURL: "http://localhost:1234/v1", where: "local" },
};

const ALIASES: Record<string, string> = { grok: "xai", "x.ai": "xai", "llama.cpp": "llamacpp", "llama-cpp": "llamacpp", "lm-studio": "lmstudio", google: "gemini", claude: "anthropic", openai_compatible: "openai-compatible", custom: "openai-compatible" };

/** "anthropic", "openai-compatible" or a preset name; undefined when unknown. */
export function providerId(provider: string | undefined): string | undefined {
  const p = (provider ?? "anthropic").trim().toLowerCase();
  const id = ALIASES[p] ?? p;
  return id === "anthropic" || id === "openai-compatible" || id in PRESETS ? id : undefined;
}

export const PROVIDER_NAMES = ["anthropic", "openai-compatible", ...Object.keys(PRESETS)];

export class ModelConfigError extends Error {}

/** How one role (the worker or Kip Check) on one route reaches its model. */
export interface BackendConfig {
  /** "anthropic" (default), a preset (xai, openai, groq, openrouter, together, deepseek, mistral, gemini, ollama, vllm, llamacpp, lmstudio) or "openai-compatible" with a baseURL. */
  provider?: string;
  model?: string;
  baseURL?: string;
  /** Prefer apiKeyEnv: secrets belong in .env, not kip.config.json. */
  apiKey?: string;
  /** The .env variable holding the key. Default: the preset's (XAI_API_KEY for xai, and so on). */
  apiKeyEnv?: string;
  /** Read the answer as it is written (server-sent events). Helps with slow local models and proxies that cut long, quiet connections. */
  stream?: boolean;
  /** Send the job's effort as reasoning_effort. Only for models that take it (OpenAI o-series and GPT-5, Grok mini models); others reject it. */
  reasoningEffort?: boolean;
  /** How long one call may take before Kip gives up. Default 10 minutes. */
  timeoutMs?: number;
}

/** The key for an OpenAI-compatible backend, from the config or .env. Empty when none is needed or none is set. */
export function keyFor(c: BackendConfig, env: Record<string, string | undefined>): string {
  const id = providerId(c.provider);
  const keyEnv = c.apiKeyEnv ?? (id && id in PRESETS ? PRESETS[id].keyEnv : undefined);
  return c.apiKey ?? (keyEnv ? env[keyEnv] ?? "" : "");
}

/** Does this backend have what it needs to make a call (a key, unless it's a server that needs none)? */
export function backendReady(c: BackendConfig, env: Record<string, string | undefined>, route: Route = "cloud"): boolean {
  const id = providerId(c.provider);
  if (!id) return false;
  if (id === "anthropic") return route === "local" || !!(c.apiKey || (c.apiKeyEnv ? env[c.apiKeyEnv] : env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN));
  if (id === "openai-compatible") return !!c.baseURL && (!c.apiKeyEnv || !!env[c.apiKeyEnv] || !!c.apiKey);
  return !PRESETS[id].keyEnv || !!keyFor(c, env);
}

/** The .env variable a person should set for this backend, for error messages. */
export function keyEnvName(c: BackendConfig): string | undefined {
  const id = providerId(c.provider);
  if (c.apiKeyEnv) return c.apiKeyEnv;
  if (id === "anthropic") return "ANTHROPIC_API_KEY";
  return id && id in PRESETS ? PRESETS[id].keyEnv : undefined;
}

export function isLocalURL(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\./.test(h) || h === "host.docker.internal"
      || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^f[cd][0-9a-f]{2}:/i.test(h) || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".internal");
  } catch { return false; }
}

/** An error from the provider, with the HTTP status when there was one. */
export class ProviderError extends Error {
  constructor(message: string, readonly status?: number, readonly kind: "http" | "network" | "timeout" | "shape" = "http") { super(message); }
}

// ---------- translation: Kip's messages to Chat Completions ----------

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** Text of a tool result's content, which may be a string or a list of blocks. */
function resultText(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).filter(Boolean).join("\n");
  return c === undefined || c === null ? "" : JSON.stringify(c);
}

export function toChatMessages(system: string, messages: Anthropic.MessageParam[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of messages) {
    if (typeof m.content === "string") { out.push({ role: m.role, content: m.content } as ChatMessage); continue; }
    const blocks = m.content as unknown as { type: string; [k: string]: unknown }[];
    if (m.role === "assistant") {
      // Only text and tool calls carry over; thinking and server-tool blocks
      // belong to the Anthropic API and mean nothing to another provider.
      const text = blocks.filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("\n");
      const calls = blocks.filter((b) => b.type === "tool_use").map((b) => ({ id: String(b.id), type: "function" as const, function: { name: String(b.name), arguments: JSON.stringify(b.input ?? {}) } }));
      if (!text && !calls.length) continue;
      out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // A user turn: tool results first (they must follow the assistant's calls directly), then any text.
    for (const b of blocks.filter((b) => b.type === "tool_result")) {
      const text = resultText(b.content);
      out.push({ role: "tool", tool_call_id: String(b.tool_use_id), content: b.is_error ? `Error: ${text}` : text });
    }
    const text = blocks.filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("\n");
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

export function toChatTools(tools: ToolSpec[]) {
  return tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.input_schema } }));
}

const EFFORT: Record<string, string> = { low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };

export function chatBody(req: TurnRequest, model: string, opts: { maxTokensField: "max_tokens" | "max_completion_tokens"; stream: boolean; reasoningEffort: boolean; defaultMaxTokens: number }) {
  const body: Record<string, unknown> = {
    model,
    messages: toChatMessages(req.system, req.messages),
    [opts.maxTokensField]: req.maxTokens ?? opts.defaultMaxTokens,
  };
  if (req.tools.length) {
    body.tools = toChatTools(req.tools);
    body.tool_choice = req.decideTool ? { type: "function", function: { name: req.decideTool } } : "auto";
  }
  // Kip Check and Kip Decide want the same answer every time.
  if (req.decideTool) body.temperature = 0;
  if (opts.reasoningEffort && req.effort) body.reasoning_effort = req.decideTool ? "low" : EFFORT[req.effort];
  if (opts.stream) { body.stream = true; body.stream_options = { include_usage: true }; }
  return body;
}

// ---------- translation: the answer back to Kip's shape ----------

interface ChatToolCall { id?: string; type?: string; function?: { name?: string; arguments?: unknown } }
interface ChatAnswer {
  model?: string;
  choices?: { message?: { content?: unknown; tool_calls?: ChatToolCall[]; refusal?: unknown }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null } | null;
}

let seq = 0;
const callId = () => `call_kip_${Date.now().toString(36)}_${++seq}`;

/** Tool arguments as an object. Anything that isn't a JSON object comes back as {}: the action is then checked as asked for with no details, and tools refuse missing fields. */
export function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

/** A JSON object written as plain text (some servers ignore a forced tool and answer in text). */
function jsonInText(text: string): Record<string, unknown> | null {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!t.startsWith("{") || !t.endsWith("}")) return null;
  try { const v = JSON.parse(t); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

const STOP: Record<string, string> = { stop: "end_turn", tool_calls: "tool_use", function_call: "tool_use", length: "max_tokens", content_filter: "refusal" };

export function fromChatAnswer(a: ChatAnswer, req: TurnRequest, model: string): Omit<Turn, "ms"> {
  const choice = a.choices?.[0];
  if (!choice) throw new ProviderError("the answer had no choices", undefined, "shape");
  const msg = choice.message ?? {};
  const content: Record<string, unknown>[] = [];
  const text = typeof msg.content === "string" ? msg.content
    : Array.isArray(msg.content) ? msg.content.map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).join("") : "";
  const calls = (msg.tool_calls ?? []).filter((c) => c?.function?.name);
  if (text.trim()) content.push({ type: "text", text, citations: null });
  for (const c of calls) content.push({ type: "tool_use", id: c.id || callId(), name: String(c.function!.name), input: parseArgs(c.function!.arguments) });
  // A forced Kip Check or Kip Decide answer written as plain JSON is read as
  // that tool call. It still goes through every check a real call does.
  if (req.decideTool && !calls.length) {
    const j = jsonInText(text);
    if (j) content.push({ type: "tool_use", id: callId(), name: req.decideTool, input: j });
  }
  let stopReason = STOP[choice.finish_reason ?? ""] ?? choice.finish_reason ?? null;
  if (content.some((b) => b.type === "tool_use")) stopReason = "tool_use";
  else if (typeof msg.refusal === "string" && msg.refusal) stopReason = "refusal";
  const prompt = a.usage?.prompt_tokens ?? 0;
  const cached = a.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    content: content as unknown as Anthropic.ContentBlock[],
    stopReason,
    model: typeof a.model === "string" && a.model ? a.model : model,
    inputTokens: Math.max(0, prompt - cached),
    outputTokens: a.usage?.completion_tokens ?? 0,
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  };
}

/** Puts a streamed answer (server-sent events) back together as one answer. */
export async function readStream(body: ReadableStream<Uint8Array>): Promise<ChatAnswer> {
  const decoder = new TextDecoder();
  let buf = "";
  let text = "";
  let model: string | undefined;
  let finish: string | null = null;
  let usage: ChatAnswer["usage"] = null;
  const calls: { id?: string; name: string; args: string }[] = [];
  const handle = (data: string) => {
    if (data === "[DONE]") return;
    let chunk: { model?: string; choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[]; usage?: ChatAnswer["usage"]; error?: { message?: string } };
    try { chunk = JSON.parse(data); } catch { return; }
    if (chunk.error) throw new ProviderError(String(chunk.error.message ?? "the stream reported an error"));
    model ??= chunk.model;
    if (chunk.usage) usage = chunk.usage;
    for (const ch of chunk.choices ?? []) {
      if (ch.finish_reason) finish = ch.finish_reason;
      if (typeof ch.delta?.content === "string") text += ch.delta.content;
      for (const tc of ch.delta?.tool_calls ?? []) {
        const i = tc.index ?? calls.length;
        calls[i] ??= { name: "", args: "" };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].name += tc.function.name;
        if (tc.function?.arguments) calls[i].args += tc.function.arguments;
      }
    }
  };
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    buf += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (line.startsWith("data:")) handle(line.slice(5).trim());
    }
    if (done) break;
  }
  if (buf.startsWith("data:")) handle(buf.slice(5).trim());
  return {
    model,
    usage,
    choices: [{
      finish_reason: finish,
      message: { content: text, tool_calls: calls.filter(Boolean).map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } })) },
    }],
  };
}

// ---------- the client ----------

export interface ChatClientOptions {
  baseURL: string;
  apiKey?: string;
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  stream?: boolean;
  reasoningEffort?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  defaultMaxTokens?: number;
}

export class ChatClient {
  constructor(private o: ChatClientOptions) {}

  async turn(req: TurnRequest, model: string): Promise<Omit<Turn, "ms">> {
    const body = chatBody(req, model, {
      maxTokensField: this.o.maxTokensField ?? "max_tokens",
      stream: !!this.o.stream,
      reasoningEffort: !!this.o.reasoningEffort,
      defaultMaxTokens: this.o.defaultMaxTokens ?? 16000,
    });
    const url = `${this.o.baseURL.replace(/\/+$/, "")}/chat/completions`;
    const retries = this.o.maxRetries ?? 2;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: this.o.stream ? "text/event-stream" : "application/json", ...(this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {}) },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.o.timeoutMs ?? 600_000),
          redirect: "error",
        });
      } catch (err) {
        const e = err as Error;
        const timeout = e.name === "TimeoutError" || e.name === "AbortError";
        if (!timeout && attempt < retries) { await pause(attempt); continue; }
        throw new ProviderError(timeout ? "the call took too long" : (e.message || "could not connect"), undefined, timeout ? "timeout" : "network");
      }
      if (!res.ok) {
        const detail = await errorDetail(res);
        if ((res.status === 429 || res.status >= 500) && attempt < retries) { await pause(attempt, res.headers.get("retry-after")); continue; }
        throw new ProviderError(detail, res.status);
      }
      const answer = this.o.stream && res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")
        ? await readStream(res.body)
        : (await res.json()) as ChatAnswer;
      return fromChatAnswer(answer, req, model);
    }
  }
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    const m = typeof j.error === "string" ? j.error : j.error?.message ?? j.message;
    if (m) return String(m).slice(0, 300);
  } catch { /* not JSON */ }
  return (text || res.statusText || `HTTP ${res.status}`).slice(0, 300);
}

function pause(attempt: number, retryAfter?: string | null) {
  const asked = retryAfter ? Number(retryAfter) * 1000 : NaN;
  const ms = Number.isFinite(asked) && asked >= 0 ? Math.min(asked, 10_000) : 400 * 2 ** attempt;
  return new Promise((r) => setTimeout(r, ms));
}
