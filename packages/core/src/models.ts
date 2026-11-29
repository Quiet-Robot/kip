// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Two kinds of model, one interface.
//
//   cloud  Claude through the Anthropic API (default claude-opus-5-5). Used for
//          the hard parts when the client's data rules allow it.
//   local  Any server that speaks the Anthropic Messages API on the client's own
//          box: vLLM, Ollama, llama.cpp server, LM Studio. Used for anything the
//          data rules say must stay in the building.
//
// Both go through the official Anthropic SDK; the local one just has a baseURL.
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
}

export interface Turn {
  content: Anthropic.ContentBlock[];
  stopReason: string | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ModelConfig {
  cloud?: { model?: string; apiKey?: string; baseURL?: string; effort?: TurnRequest["effort"]; checkerEffort?: TurnRequest["effort"] };
  local?: { model: string; baseURL: string; apiKey?: string };
}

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
    return route === "cloud" ? (this.config.cloud?.model ?? "claude-opus-5-5") : (this.config.local?.model ?? "none");
  }

  async turn(route: Route, req: TurnRequest): Promise<Turn> {
    try {
      return await this.rawTurn(route, req);
    } catch (err) {
      throw new Error(plainError(route, err));
    }
  }

  private async rawTurn(route: Route, req: TurnRequest): Promise<Turn> {
    if (route === "cloud") {
      if (!this.cloudClient) throw new Error("No cloud model is set up for this install.");
      const model = this.name("cloud");
      // Server-side fallbacks: if Claude declines on a policy ground, the API
      // retries on a fallback model inside the same call.
      const res = await this.cloudClient.beta.messages.create({
        model,
        max_tokens: req.maxTokens ?? 16000,
        system: req.system,
        messages: req.messages as Anthropic.Beta.BetaMessageParam[],
        tools: req.tools as Anthropic.Beta.BetaTool[],
        output_config: { effort: req.effort ?? this.config.cloud?.effort ?? "high" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      return {
        content: res.content as unknown as Anthropic.ContentBlock[],
        stopReason: res.stop_reason,
        model: res.model,
        inputTokens: res.usage.input_tokens,
        outputTokens: res.usage.output_tokens,
      };
    }
    if (!this.localClient) throw new Error("No local model is set up for this install.");
    const res = await this.localClient.messages.create({
      model: this.name("local"),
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
