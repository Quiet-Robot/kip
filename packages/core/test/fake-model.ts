// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// A stand-in for an Anthropic-compatible model server (the API, vLLM or Ollama).
// Tests script its answers; Kip talks to it through the real Anthropic SDK.
import { createServer, type Server } from "node:http";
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
  private server: Server;
  url = "";
  /** Milliseconds to wait before answering a request (to test calls that overlap). */
  delay: (req: FakeRequest) => number = () => 0;
  constructor(public script: Script, public modelName = "fake-model") {
    this.server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const b = JSON.parse(body || "{}");
        const system = typeof b.system === "string" ? b.system : (b.system ?? []).map((s: { text: string }) => s.text).join("\n");
        const fr: FakeRequest = { path: req.url ?? "", system, messages: b.messages ?? [], tools: b.tools ?? [], body: b, headers: req.headers };
        this.requests.push(fr);
        let content: Block[];
        try { content = this.script(fr); } catch (e) { res.writeHead(500); res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: String(e) } })); return; }
        const reply = () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({
          id: `msg_${++n}`, type: "message", role: "assistant", model: this.modelName, content,
          stop_reason: content.some((c) => c.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 20 },
        })); };
        const wait = this.delay(fr);
        if (wait > 0) setTimeout(reply, wait); else reply();
      });
    });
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
