// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Two routes, two roles, any provider.
//
// A route says where data may go:
//   cloud  A model run by someone else. Private values are swapped for
//          placeholders before anything is sent. Used when the client's data
//          rules allow it.
//   local  A model on the client's own machine or network. Used for anything
//          the data rules say must stay in the building.
//
// A role says what the model is for:
//   worker   Does the work: reads, drafts, calls tools.
//   checker  Kip Check (and Kip Decide and the reviewer): one typed question,
//            answered through a forced tool call.
//
// Each route and role can use any provider:
//   anthropic          Claude through the Anthropic API (the default; default
//                      model claude-haiku-5-5), or on the local route any
//                      server that speaks the Anthropic Messages API.
//   xai, openai, groq, openrouter, together, deepseek, mistral, gemini
//                      Hosted models through their OpenAI-compatible API.
//   ollama, vllm, llamacpp, lmstudio
//                      Servers on this machine, OpenAI-compatible API.
//   openai-compatible  Anything else that speaks Chat Completions; give baseURL.
//
// For example, Grok does the work and Claude Haiku answers Kip Check:
//   "cloud": { "provider": "xai", "model": "grok-4",
//              "checker": { "provider": "anthropic", "model": "claude-haiku-5-5" } }
//
// Kip Check's safety doesn't depend on the model: its rules run in code, and
// any answer it can't verify asks a person (see checker.ts and providers.ts).
import Anthropic from "@anthropic-ai/sdk";
import { ChatClient, ModelConfigError, PRESETS, ProviderError, backendReady, isLocalURL, keyEnvName, keyFor, providerId, PROVIDER_NAMES, type BackendConfig } from "./providers.ts";

export type Route = "cloud" | "local";
export type Role = "worker" | "checker";

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
}

export interface TurnRequest {
  system: string;
  messages: Anthropic.MessageParam[];
  tools: ToolSpec[];
  maxTokens?: number;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** Which model on the route answers: the worker (default) or Kip Check's. */
  role?: Role;
  /** Use this model name instead of the role's default, on the role's provider. */
  model?: string;
  /** A Kip Check turn: the model must answer by calling this one tool. */
  decideTool?: string;
  /**
   * Prompt caching (Anthropic). "fixed" caches the tools and system prompt (the
   * same on every call, e.g. Kip Check's question). "conversation" also caches
   * the history so far, for multi-step runs. Cache reads cost a tenth of normal
   * input; a write costs 1.25x, and entries last 5 minutes after last use.
   * OpenAI-compatible providers that cache do it on their own.
   */
  cache?: "fixed" | "conversation";
  /**
   * Called with each piece of the answer as the model writes it, so a person
   * watching sees it appear. Only the Anthropic cloud route streams; other
   * providers answer in one piece.
   */
  onText?: (delta: string) => void;
}

export interface Turn {
  content: Anthropic.ContentBlock[];
  stopReason: string | null;
  model: string;
  /** Input tokens billed at the full price (not read from or written to the cache). */
  inputTokens: number;
  outputTokens: number;
  /** Input tokens read from the prompt cache (a tenth of the price). */
  cacheReadTokens?: number;
  /** Input tokens written to the prompt cache (1.25x the price). */
  cacheWriteTokens?: number;
  /** How long the call took, in milliseconds. */
  ms: number;
}

export interface RouteConfig extends BackendConfig {
  effort?: TurnRequest["effort"];
  checkerEffort?: TurnRequest["effort"];
  /** Effort for a short question asked through "Ask Kip" (default low): quick answers come back sooner. */
  quickEffort?: TurnRequest["effort"];
  /** The model Kip Check asks first, on the same provider. Default claude-haiku-5-5 on Anthropic's cloud, otherwise the worker's model. */
  deciderModel?: string;
  /** Kip Check on its own provider (e.g. Grok works, Haiku checks). Fields it leaves out come from the route when the provider is the same. */
  checker?: BackendConfig;
}

export interface ModelConfig {
  cloud?: RouteConfig;
  local?: RouteConfig & { model: string };
}

export const DEFAULT_CLOUD_MODEL = "claude-haiku-5-5";
export const DEFAULT_DECIDER_MODEL = "claude-haiku-5-5";

interface Backend {
  provider: string;
  /** For people: "Claude", "xAI Grok", "Ollama"... */
  label: string;
  model: string;
  /** Tells two backends apart (same provider, address and model means the same model). */
  key: string;
  keyEnv?: string;
  /** Runs on this machine or network. */
  local: boolean;
  turn(req: TurnRequest, model: string): Promise<Omit<Turn, "ms">>;
}

export class Models {
  private backends = new Map<string, Backend>();

  constructor(public config: ModelConfig, private env: Record<string, string | undefined> = process.env) {
    this.backends = Models.build(config, env);
  }

  /**
   * Switches to another set of models in place (the AI model page does this),
   * so the engine, Kip Check and Kip Decide all use it from their next call.
   * Throws a ModelConfigError and changes nothing when the new set is wrong.
   */
  reconfigure(config: ModelConfig) {
    this.backends = Models.build(config, this.env);
    this.config = config;
  }

  private static build(config: ModelConfig, env: Record<string, string | undefined>) {
    const backends = new Map<string, Backend>();
    for (const route of ["cloud", "local"] as const) {
      const rc = config[route];
      if (!rc) continue;
      const worker = makeBackend(route, "worker", rc, env);
      backends.set(`${route}:worker`, worker);
      // Kip Check: its own provider when `checker` names one, else the worker's client with the decider model.
      const cc = rc.checker;
      const sameProvider = !cc || !cc.provider || providerId(cc.provider) === worker.provider;
      if (cc && !(sameProvider && !cc.baseURL && !cc.apiKey && !cc.apiKeyEnv && cc.stream === undefined && cc.reasoningEffort === undefined && cc.timeoutMs === undefined)) {
        const merged: RouteConfig = sameProvider
          ? { ...rc, ...cc, checker: undefined, model: cc.model ?? rc.deciderModel ?? defaultDecider(route, worker) }
          : { ...cc, model: cc.model };
        backends.set(`${route}:checker`, makeBackend(route, "checker", merged, env));
      } else {
        const model = cc?.model ?? rc.deciderModel ?? defaultDecider(route, worker);
        backends.set(`${route}:checker`, { ...worker, model, key: `${worker.key.replace(/#[^#]*$/, "")}#${model}` });
      }
    }
    return backends;
  }

  has(route: Route) {
    return this.backends.has(`${route}:worker`);
  }

  /** The worker's model on this route. */
  name(route: Route) {
    return this.backends.get(`${route}:worker`)?.model ?? (route === "cloud" ? DEFAULT_CLOUD_MODEL : "none");
  }

  /** The model Kip Check asks first on this route. */
  deciderName(route: Route) {
    return this.backends.get(`${route}:checker`)?.model ?? this.name(route);
  }

  /** The provider id of this route's model ("anthropic", "openai", ...), or null when none is set up. */
  provider(route: Route, role: Role = "worker") {
    return this.backends.get(`${route}:${role}`)?.provider ?? null;
  }

  /** Who runs this route's model, for people: "Claude", "xAI Grok", "Ollama"... */
  providerLabel(route: Route, role: Role = "worker") {
    return this.backends.get(`${route}:${role}`)?.label ?? "none";
  }

  /** True when the two answer with the same model (same provider, address and name). */
  same(a: [Route, Role], b: [Route, Role]) {
    const x = this.backends.get(`${a[0]}:${a[1]}`), y = this.backends.get(`${b[0]}:${b[1]}`);
    return !!x && !!y && x.key === y.key;
  }

  async turn(route: Route, req: TurnRequest): Promise<Turn> {
    const b = this.backends.get(`${route}:${req.role ?? "worker"}`);
    if (!b) throw new Error(route === "local" ? "No local model is set up for this install." : "No cloud model is set up for this install.");
    const started = performance.now();
    try {
      const t = await b.turn(req, req.model ?? b.model);
      return { ...t, ms: Math.round(performance.now() - started) };
    } catch (err) {
      throw new Error(plainError(route, err, b));
    }
  }
}

function defaultDecider(route: Route, worker: Backend) {
  return route === "cloud" && worker.provider === "anthropic" ? DEFAULT_DECIDER_MODEL : worker.model;
}

function makeBackend(route: Route, role: Role, c: RouteConfig, env: Record<string, string | undefined>): Backend {
  const where = role === "checker" ? `models.${route}.checker` : `models.${route}`;
  const provider = providerId(c.provider);
  if (!provider) throw new ModelConfigError(`${where}.provider: "${c.provider}" isn't one Kip knows. Use one of: ${PROVIDER_NAMES.join(", ")}.`);
  const preset = PRESETS[provider];

  if (provider === "anthropic") {
    if (route === "local" && !c.baseURL) throw new ModelConfigError(`${where}: a local model needs a baseURL (the address of the server on this machine).`);
    const model = c.model ?? (route === "cloud" ? DEFAULT_CLOUD_MODEL : "");
    if (!model) throw new ModelConfigError(`${where}.model: name the model the server runs.`);
    const apiKey = c.apiKey ?? (c.apiKeyEnv ? env[c.apiKeyEnv] : undefined);
    const client = route === "cloud"
      ? new Anthropic({ ...(apiKey ? { apiKey } : {}), ...(c.baseURL ? { baseURL: c.baseURL } : {}) })
      : new Anthropic({ baseURL: c.baseURL, apiKey: apiKey ?? "local", maxRetries: 1 });
    return {
      provider, model, label: route === "cloud" ? "Claude" : "The local model", keyEnv: keyEnvName(c), local: route === "local" || (!!c.baseURL && isLocalURL(c.baseURL)),
      key: `anthropic@${c.baseURL ?? "api"}#${model}`,
      turn: (req, m) => (route === "cloud" ? anthropicCloudTurn(client, c, req, m) : anthropicLocalTurn(client, req, m)),
    };
  }

  // OpenAI-compatible.
  const baseURL = c.baseURL ?? preset?.baseURL;
  if (!baseURL) throw new ModelConfigError(`${where}.baseURL: "openai-compatible" needs the server's address, like http://localhost:8000/v1.`);
  if (!c.model) throw new ModelConfigError(`${where}.model: name the model to use with ${preset?.label ?? baseURL}.`);
  // Data the rules keep local must never reach a hosted provider by mistake.
  if (route === "local" && (preset?.where === "cloud" || (!preset && !c.baseURL))) {
    throw new ModelConfigError(`${where}: ${preset?.label ?? provider} is a hosted service, not a model on this machine. The local route is for data that must stay here; use it under models.cloud instead.`);
  }
  const client = new ChatClient({
    baseURL,
    apiKey: keyFor(c, env) || undefined,
    maxTokensField: preset?.maxTokensField,
    stream: c.stream,
    reasoningEffort: c.reasoningEffort,
    timeoutMs: c.timeoutMs,
    maxRetries: route === "local" || isLocalURL(baseURL) ? 1 : 2,
    defaultMaxTokens: route === "local" ? 8000 : 16000,
  });
  return {
    provider, model: c.model, label: preset?.label ?? (route === "local" ? "The local model" : new URL(baseURL).host),
    keyEnv: keyEnvName(c), key: `${provider}@${baseURL}#${c.model}`, local: route === "local" || isLocalURL(baseURL),
    turn: (req, m) => client.turn(req, m),
  };
}

/** Connections found not to pass streams on; they get one-piece answers from then on. */
const noStream = new WeakSet<object>();

async function anthropicCloudTurn(client: Anthropic, c: RouteConfig, req: TurnRequest, model: string): Promise<Omit<Turn, "ms">> {
  if (req.decideTool && model.startsWith("claude-haiku")) {
    // Kip Check on Haiku: one forced call to the decide tool, schema
    // enforced (strict), thinking off, low effort. Haiku has no
    // server-side fallback; a refusal or odd answer means a person decides.
    const res = await client.messages.create({
      model,
      max_tokens: req.maxTokens ?? 1024,
      system: systemFor(req),
      messages: req.messages,
      tools: req.tools.map((t) => ({ ...t, strict: true })) as Anthropic.Tool[],
      tool_choice: { type: "tool", name: req.decideTool },
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      ...(req.cache === "conversation" ? { cache_control: { type: "ephemeral" as const } } : {}),
    });
    return { content: res.content, stopReason: res.stop_reason, model: res.model, ...usage(res.usage) };
  }
  // Server-side fallbacks: if Claude declines on a policy ground, the API
  // retries on a fallback model inside the same call. Haiku has no
  // server-side fallback, so a Haiku turn is a plain call.
  const haiku = model.startsWith("claude-haiku");
  const params = {
    model,
    max_tokens: req.maxTokens ?? 16000,
    system: systemFor(req),
    messages: req.messages as Anthropic.Beta.BetaMessageParam[],
    tools: req.tools as Anthropic.Beta.BetaTool[],
    output_config: { effort: req.effort ?? c.effort ?? "high" },
    ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
    ...(req.cache === "conversation" ? { cache_control: { type: "ephemeral" as const } } : {}),
  };
  let res;
  if (req.onText && !noStream.has(client)) {
    // Streamed, so the answer shows up as it is written. The finished message is the same as an unstreamed one.
    const onText = req.onText;
    let sent = false;
    try {
      const stream = client.beta.messages.stream(params as Parameters<typeof client.beta.messages.stream>[0]);
      stream.on("text", (delta) => { sent = true; onText(delta); });
      res = await stream.finalMessage();
    } catch (err) {
      // Something between Kip and the model (an older proxy, a test server)
      // may not pass streams on. Ask again in one piece and stop streaming there.
      const status = (err as { status?: number }).status;
      if (sent || !(status === 400 || status === 415 || /chunks|event-stream|content-type/i.test(String((err as Error).message)))) throw err;
      noStream.add(client);
      res = await client.beta.messages.create(params as Parameters<typeof client.beta.messages.create>[0] & { stream?: false });
    }
  } else {
    res = await client.beta.messages.create(params as Parameters<typeof client.beta.messages.create>[0] & { stream?: false });
  }
  return { content: res.content as unknown as Anthropic.ContentBlock[], stopReason: res.stop_reason, model: res.model, ...usage(res.usage) };
}

async function anthropicLocalTurn(client: Anthropic, req: TurnRequest, model: string): Promise<Omit<Turn, "ms">> {
  const res = await client.messages.create({
    model,
    max_tokens: req.maxTokens ?? 8000,
    system: req.system,
    messages: req.messages,
    tools: req.tools as Anthropic.Tool[],
  });
  return {
    content: res.content,
    stopReason: res.stop_reason,
    model: res.model,
    inputTokens: res.usage?.input_tokens ?? 0,
    outputTokens: res.usage?.output_tokens ?? 0,
  };
}

/** The system prompt, marked for caching when asked (this caches the tools too, which come first). */
function systemFor(req: TurnRequest): string | Anthropic.TextBlockParam[] {
  if (!req.cache) return req.system;
  return [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }];
}

function usage(u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  return { inputTokens: u.input_tokens, outputTokens: u.output_tokens, cacheReadTokens: u.cache_read_input_tokens ?? 0, cacheWriteTokens: u.cache_creation_input_tokens ?? 0 };
}

/** Turns API errors into a sentence an office manager can act on. */
export function plainError(route: Route, err: unknown, b?: { label: string; keyEnv?: string; local: boolean }): string {
  const who = b?.label ?? (route === "cloud" ? "Claude" : "The local model");
  const keyEnv = b?.keyEnv ?? "ANTHROPIC_API_KEY";
  const e = err as { status?: number; message?: string; name?: string };
  const detail = (e.message ?? String(err)).slice(0, 200);
  const local = b ? b.local : route === "local";
  const unreachable = local
    ? `Kip couldn't reach ${who === "The local model" ? "the local model" : who}. Check that it's running at the address in kip.config.json (or KIP_LOCAL_MODEL_URL).`
    : `Kip couldn't reach ${who}. Check this computer's internet connection, then try again.`;
  if (err instanceof ProviderError) {
    if (err.kind === "network") return unreachable;
    if (err.kind === "timeout") return `${who} took too long to answer. Try again, or give it more time with timeoutMs in kip.config.json.`;
    if (err.kind === "shape") return `${who} sent an answer Kip couldn't read (${detail}).`;
    switch (err.status) {
      case 401: return `${who} didn't accept the API key. Check ${keyEnv} in your .env file, then restart Kip.`;
      case 403: return `${who} refused access with this API key (${detail}).`;
      case 404: return `${who} doesn't know that model name or address (${detail}). Check the model in kip.config.json.`;
      case 429: return `${who} is busy or this account hit its usage limit. Try again in a minute. (${detail})`;
      default:
        if ((err.status ?? 0) >= 500) return `${who} had a problem on its side. Try again in a minute.`;
        return `${who} returned an error: ${detail}`;
    }
  }
  if (err instanceof Anthropic.AuthenticationError) return `${who} didn't accept the API key. Check ${keyEnv} in your .env file, then restart Kip.`;
  if (err instanceof Anthropic.PermissionDeniedError) return `${who} refused access with this API key (${detail}).`;
  if (err instanceof Anthropic.RateLimitError) return `${who} is busy or this account hit its usage limit. Try again in a minute. (${detail})`;
  if (err instanceof Anthropic.APIConnectionError) return unreachable;
  if (err instanceof Anthropic.NotFoundError) return `${who} doesn't know that model name (${detail}). Check the model in kip.config.json.`;
  if (err instanceof Anthropic.InternalServerError) return `${who} had a problem on its side. Try again in a minute.`;
  if (err instanceof Anthropic.APIError) return `${who} returned an error: ${detail}`;
  return detail;
}

export { backendReady, keyEnvName, ModelConfigError, PRESETS, PROVIDER_NAMES, providerId, type BackendConfig };
