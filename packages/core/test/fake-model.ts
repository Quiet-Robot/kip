// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// A stand-in for a model server: Anthropic-compatible (the API, vLLM or Ollama)
// and OpenAI Chat Completions-compatible (xAI, OpenAI, Groq, Ollama...).
// Tests script its answers; Kip talks to it through the real Anthropic SDK.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeRequest {
  path: string;
  system: string;
  messages: { role: string; content: unknown }[];
  tools: { name: string }[];
  body: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
}

export type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
export type Script = (req: FakeRequest) => Block[];

let n = 0;
export const text = (t: string): Block => ({ type: "text", text: t });
export const call = (name: string, input: unknown): Block => ({ type: "tool_use", id: `toolu_${++n}`, name, input });

export class FakeModel {
  requests: FakeRequest[] = [];
  /** What GET /models lists (both API shapes). */
  models: string[] = [];
  listRequests: { path: string; headers: Record<string, string | string[] | undefined> }[] = [];
  private server: Server;
  url = "";
  /** Milliseconds to wait before answering a request (to test calls that overlap). */
  delay: (req: FakeRequest) => number = () => 0;
  /** A stop reason to answer with instead of the usual one (say "max_tokens", for a reply cut off by the length limit). */
  stopFor: (req: FakeRequest) => string | undefined = () => undefined;
  constructor(public script: Script, public modelName = "fake-model") {
    this.server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        if (req.method === "GET" && /\/models(\?|$)/.test(req.url ?? "")) {
          this.listRequests.push({ path: req.url ?? "", headers: req.headers });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify((req.url ?? "").startsWith("/v1/models") && req.headers["anthropic-version"]
            ? { data: this.models.map((id) => ({ type: "model", id, display_name: id, created_at: "2026-01-01T00:00:00Z" })), has_more: false, first_id: this.models[0] ?? null, last_id: this.models.at(-1) ?? null }
            : { object: "list", data: this.models.map((id) => ({ id, object: "model" })) }));
          return;
        }
        const b = JSON.parse(body || "{}");
        if ((req.url ?? "").endsWith("/chat/completions")) return this.chat(req, res, b);
        const system = typeof b.system === "string" ? b.system : (b.system ?? []).map((s: { text: string }) => s.text).join("\n");
        const fr: FakeRequest = { path: req.url ?? "", system, messages: b.messages ?? [], tools: b.tools ?? [], body: b, headers: req.headers };
        this.requests.push(fr);
        let content: Block[];
        try { content = this.script(fr); } catch (e) { res.writeHead(500); res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: String(e) } })); return; }
        const reply = () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({
          id: `msg_${++n}`, type: "message", role: "assistant", model: this.modelName, content,
          stop_reason: this.stopFor(fr) ?? (content.some((c) => c.type === "tool_use") ? "tool_use" : "end_turn"), stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 20 },
        })); };
        const wait = this.delay(fr);
        if (wait > 0) setTimeout(reply, wait); else reply();
      });
    });
  }
  /**
   * The OpenAI Chat Completions side (xAI, OpenAI, Groq, Ollama...). The request
   * is shown to the script in Anthropic's shape, so the same scripts and helpers
   * work for both; `body` keeps the raw request.
   */
  private chat(req: IncomingMessage, res: ServerResponse, b: Record<string, unknown>) {
    const raw = (b.messages ?? []) as { role: string; content?: unknown; tool_calls?: { id: string; function: { name: string; arguments: string } }[]; tool_call_id?: string }[];
    const system = raw.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n");
    const messages: { role: string; content: unknown }[] = [];
    for (const m of raw) {
      if (m.role === "system") continue;
      if (m.role === "tool") {
        const block = { type: "tool_result", tool_use_id: m.tool_call_id, content: m.content };
        const last = messages[messages.length - 1];
        if (last?.role === "user" && Array.isArray(last.content)) (last.content as unknown[]).push(block); else messages.push({ role: "user", content: [block] });
        continue;
      }
      if (m.role === "assistant") {
        messages.push({ role: "assistant", content: [...(m.content ? [{ type: "text", text: m.content }] : []), ...(m.tool_calls ?? []).map((c) => ({ type: "tool_use", id: c.id, name: c.function.name, input: JSON.parse(c.function.arguments) }))] });
        continue;
      }
      messages.push({ role: m.role, content: m.content });
    }
    const tools = ((b.tools ?? []) as { function: { name: string } }[]).map((t) => ({ name: t.function.name }));
    const fr: FakeRequest = { path: req.url ?? "", system, messages, tools, body: b, headers: req.headers };
    this.requests.push(fr);
    let content: Block[];
    try { content = this.script(fr); } catch (e) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: String(e) } })); return; }
    const textOut = content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
    const calls = content.filter((c) => c.type === "tool_use").map((c) => {
      const u = c as { id: string; name: string; input: unknown };
      return { id: u.id.replace(/^toolu_/, "call_"), type: "function", function: { name: u.name, arguments: typeof u.input === "string" ? u.input : JSON.stringify(u.input) } };
    });
    const finish = calls.length ? "tool_calls" : "stop";
    const usage = { prompt_tokens: 120, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 20 } };
    const reply = () => {
      if (!b.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: `chatcmpl_${++n}`, object: "chat.completion", model: this.modelName, choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: textOut || null, ...(calls.length ? { tool_calls: calls } : {}) } }], usage }));
        return;
      }
      // Streamed: text and each call's arguments arrive in small pieces.
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const base = { id: `chatcmpl_${++n}`, object: "chat.completion.chunk", model: this.modelName };
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant" } }] });
      for (let i = 0; i < textOut.length; i += 7) send({ ...base, choices: [{ index: 0, delta: { content: textOut.slice(i, i + 7) } }] });
      calls.forEach((c, index) => {
        send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index, id: c.id, type: "function", function: { name: c.function.name, arguments: "" } }] } }] });
        for (let i = 0; i < c.function.arguments.length; i += 5) send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: c.function.arguments.slice(i, i + 5) } }] } }] });
      });
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      send({ ...base, choices: [], usage });
      res.end("data: [DONE]\n\n");
    };
    const wait = this.delay(fr);
    if (wait > 0) setTimeout(reply, wait); else reply();
  }

  async start() {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop() { return new Promise<void>((r) => this.server.close(() => r())); }

  /** Requests from the helper loop (not the checker). */
  helperRequests() { return this.requests.filter((r) => !isChecker(r) && !isReviewer(r)); }
  checkerRequests() { return this.requests.filter((r) => r.system.startsWith("You are Kip Check")); }
}

export const isChecker = (r: FakeRequest) => r.system.startsWith("You are Kip Check");
export const isReviewer = (r: FakeRequest) => r.system.startsWith("You are Kip's reviewer");

/** What the last message in the conversation says (text or tool results). */
export function lastUser(r: FakeRequest): string {
  const m = r.messages[r.messages.length - 1];
  return typeof m.content === "string" ? m.content : JSON.stringify(m.content);
}

/** How many assistant turns happened so far in this conversation. */
export const turnNo = (r: FakeRequest) => r.messages.filter((m) => m.role === "assistant").length;
