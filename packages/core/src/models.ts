// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Two kinds of model, one interface.
//
//   cloud  Claude through the Anthropic API (default claude-haiku-5-5, the
//          cheapest current model). Set `model` to claude-sonnet-5-5 or
//          claude-opus-5-5 for harder work. Used when the client's data rules
//          allow it.
//   local  Any server that speaks the Anthropic Messages API on the client's own
//          box: vLLM, Ollama, llama.cpp server, LM Studio. Used for anything the
//          data rules say must stay in the building.
//
// Both go through the official Anthropic SDK; the local one just has a baseURL.
//
// Kip Check (the action checker in checker.ts) asks its one typed question of
// a small, fast model: Claude Haiku by default on the cloud route. A decider
// turn on Haiku is forced to answer through the decide tool, with thinking
// off and low effort, so it answers in a fraction of a second.
import Anthropic from "@anthropic-ai/sdk";

export type Route = "cloud" | "local";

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
  /** Use this model instead of the route's default (e.g. the decider model). */
  model?: string;
  /** A Kip Check turn: the model must answer by calling this one tool. */
  decideTool?: string;
  /**
   * Prompt caching. "fixed" caches the tools and system prompt (the same on
   * every call, e.g. Kip Check's question). "conversation" also caches the
   * history so far, for multi-step runs. Cache reads cost a tenth of normal
   * input; a write costs 1.25x, and entries last 5 minutes after last use.
   */
  cache?: "fixed" | "conversation";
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

export interface ModelConfig {
  cloud?: {
    model?: string; apiKey?: string; baseURL?: string; effort?: TurnRequest["effort"]; checkerEffort?: TurnRequest["effort"];
    /** The model Kip Check asks first. Default claude-haiku-5-5. Set it to the same as `model` to use one model for everything. */
    deciderModel?: string;
  };
  local?: { model: string; baseURL: string; apiKey?: string; deciderModel?: string };
}

export const DEFAULT_CLOUD_MODEL = "claude-haiku-5-5";
export const DEFAULT_DECIDER_MODEL = "claude-haiku-5-5";

export class Models {
  private cloudClient?: Anthropic;
  private localClient?: Anthropic;

  constructor(public config: ModelConfig) {
    if (config.cloud) {
      this.cloudClient = new Anthropic({
        ...(config.cloud.apiKey ? { apiKey: config.cloud.apiKey } : {}),
        ...(config.cloud.baseURL ? { baseURL: config.cloud.baseURL } : {}),
      });
    }
    if (config.local) {
      this.localClient = new Anthropic({ baseURL: config.local.baseURL, apiKey: config.local.apiKey ?? "local", maxRetries: 1 });
    }
  }

  has(route: Route) {
    return route === "cloud" ? !!this.cloudClient : !!this.localClient;
  }

  name(route: Route) {
    return route === "cloud" ? (this.config.cloud?.model ?? DEFAULT_CLOUD_MODEL) : (this.config.local?.model ?? "none");
  }

  /** The model Kip Check asks first on this route. */
  deciderName(route: Route) {
    return route === "cloud" ? (this.config.cloud?.deciderModel ?? DEFAULT_DECIDER_MODEL) : (this.config.local?.deciderModel ?? this.name("local"));
  }

  async turn(route: Route, req: TurnRequest): Promise<Turn> {
    const started = performance.now();
    try {
      const t = await this.rawTurn(route, req);
      return { ...t, ms: Math.round(performance.now() - started) };
    } catch (err) {
      throw new Error(plainError(route, err));
    }
  }

  private async rawTurn(route: Route, req: TurnRequest): Promise<Omit<Turn, "ms">> {
    if (route === "cloud") {
      if (!this.cloudClient) throw new Error("No cloud model is set up for this install.");
      const model = req.model ?? this.name("cloud");
      if (req.decideTool && model.startsWith("claude-haiku")) {
        // Kip Check on Haiku: one forced call to the decide tool, schema
        // enforced (strict), thinking off, low effort. Haiku has no
        // server-side fallback; a refusal or odd answer means a person decides.
        const res = await this.cloudClient.messages.create({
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
      const res = await this.cloudClient.beta.messages.create({
        model,
        max_tokens: req.maxTokens ?? 16000,
        system: systemFor(req),
        messages: req.messages as Anthropic.Beta.BetaMessageParam[],
        tools: req.tools as Anthropic.Beta.BetaTool[],
        output_config: { effort: req.effort ?? this.config.cloud?.effort ?? "high" },
        ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        ...(req.cache === "conversation" ? { cache_control: { type: "ephemeral" as const } } : {}),
      });
      return { content: res.content as unknown as Anthropic.ContentBlock[], stopReason: res.stop_reason, model: res.model, ...usage(res.usage) };
    }
    if (!this.localClient) throw new Error("No local model is set up for this install.");
    const res = await this.localClient.messages.create({
      model: req.model ?? this.name("local"),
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
export function plainError(route: Route, err: unknown): string {
  const who = route === "cloud" ? "Claude" : "The local model";
  const e = err as { status?: number; message?: string; name?: string };
  const detail = (e.message ?? String(err)).slice(0, 200);
  if (err instanceof Anthropic.AuthenticationError) return `${who} didn't accept the API key. Check ANTHROPIC_API_KEY in your .env file, then restart Kip.`;
  if (err instanceof Anthropic.PermissionDeniedError) return `${who} refused access with this API key (${detail}).`;
  if (err instanceof Anthropic.RateLimitError) return `${who} is busy or this account hit its usage limit. Try again in a minute. (${detail})`;
  if (err instanceof Anthropic.APIConnectionError) return route === "cloud"
    ? "Kip couldn't reach Claude. Check this computer's internet connection, then try again."
    : "Kip couldn't reach the local model. Check that it's running at KIP_LOCAL_MODEL_URL.";
  if (err instanceof Anthropic.NotFoundError) return `${who} doesn't know that model name (${detail}). Check the model in kip.config.json.`;
  if (err instanceof Anthropic.InternalServerError) return `${who} had a problem on its side. Try again in a minute.`;
  if (err instanceof Anthropic.APIError) return `${who} returned an error: ${detail}`;
  return detail;
}
