// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Runs an outside integration (an MCP server someone else wrote) inside a
// Quiet Robot Sandbox instead of on the business's own computer.
//
// Every call gets a fresh microVM: Kip copies the integration's files in, a
// small bridge starts the server over stdio, makes the one MCP call and prints
// the answer, and the microVM is destroyed. The microVM can reach only the
// hosts in the integration's manifest (none if the list is empty), and only
// the settings the manifest names are passed in. Nothing is kept between
// calls, so an integration keeps its own records in its own service.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Sandboxes } from "./vendor/sandboxes.ts";

export interface IntegrationExec {
  /** Files to put in the integration's folder, by path relative to it. */
  files: Record<string, Uint8Array>;
  /** Shell command that starts the MCP server on stdio, run inside the folder. */
  start: string;
  env: Record<string, string>;
  /** Hosts the microVM may reach. Empty: no internet. */
  network: string[];
  request: { method: "tools/list" } | { method: "tools/call"; name: string; arguments: Record<string, unknown> };
  timeoutSec?: number;
  label?: string;
}

export interface IntegrationRunner {
  kind: string;
  /** Runs the bridge and returns the MCP result object. */
  call(opts: IntegrationExec): Promise<unknown>;
}

const MAX_FILES = 2000;
const MAX_BYTES = 25 * 1024 * 1024;
const SKIP = new Set([".git", ".kip-backups"]);

/** Reads the integration's folder (or the manifest's `files`) for copying into a Sandbox. */
export function collectFiles(root: string, only?: string[]): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  let count = 0, bytes = 0;
  const base = resolve(root);
  const walk = (p: string) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) if (!SKIP.has(name)) walk(join(p, name));
      return;
    }
    if (!st.isFile()) return;
    const rel = relative(base, p);
    if (rel.startsWith("..")) throw new Error(`${p} is outside the integration's folder.`);
    if (++count > MAX_FILES) throw new Error(`The integration has more than ${MAX_FILES} files. Bundle it into one file (the starter template does this) or list only what it needs under "files".`);
    bytes += st.size;
    if (bytes > MAX_BYTES) throw new Error(`The integration is bigger than ${MAX_BYTES / 1024 / 1024} MB. Bundle it, or list only what it needs under "files".`);
    out[rel.split(sep).join("/")] = readFileSync(p);
  };
  for (const entry of only ?? ["."]) walk(resolve(base, entry));
  return out;
}

/**
 * The bridge: a dependency-free Node script that speaks just enough MCP
 * (newline-delimited JSON-RPC on stdio) to make one request.
 * Reads /home/sandbox/kip-call.json: { start, request, timeoutMs }.
 */
export const BRIDGE = String.raw`
const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
const child = spawn("sh", ["-c", job.start], { cwd: process.argv[3], stdio: ["pipe", "pipe", "pipe"], env: process.env });
let buf = "", err = "";
const done = (o) => { process.stdout.write("\nKIP_RESULT " + JSON.stringify(o) + "\n"); try { child.kill("SIGKILL"); } catch {} process.exit(0); };
const timer = setTimeout(() => done({ error: "The integration didn't answer in time." + (err ? " It said: " + err.slice(-500) : "") }), job.timeoutMs);
child.stderr.on("data", (d) => { err += d; if (err.length > 20000) err = err.slice(-10000); });
child.on("exit", (c) => done({ error: "The integration stopped (exit " + c + ")." + (err ? " It said: " + err.slice(-500) : "") }));
const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
child.stdout.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id === 1) {
      if (m.error) return done({ error: "The integration refused to start: " + (m.error.message || "unknown error") });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: job.request.method, params: job.request.method === "tools/call" ? { name: job.request.name, arguments: job.request.arguments } : {} });
    } else if (m.id === 2) {
      clearTimeout(timer);
      return done(m.error ? { error: m.error.message || "unknown error" } : { result: m.result });
    }
  }
});
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "kip", version: "0.1.0" } } });
`;

function parseBridgeOutput(stdout: string, stderr: string, exitCode: number | null): unknown {
  const line = stdout.split("\n").reverse().find((l) => l.startsWith("KIP_RESULT "));
  if (!line) throw new Error(`The Sandbox didn't return an answer (exit ${exitCode}).${stderr ? ` ${stderr.slice(-300)}` : ""}`);
  const o = JSON.parse(line.slice("KIP_RESULT ".length)) as { result?: unknown; error?: string };
  if (o.error) throw new Error(o.error);
  return o.result;
}

const DIR = "/home/sandbox/integration";

/** Runs each call in a fresh Quiet Robot Sandbox (Firecracker microVM). */
export class SandboxesIntegrationRunner implements IntegrationRunner {
  kind = "sandboxes";
  private client: Sandboxes;
  constructor(opts: { apiKey: string; baseUrl?: string }) {
    this.client = new Sandboxes({ apiKey: opts.apiKey, baseUrl: opts.baseUrl });
  }

  async call(o: IntegrationExec): Promise<unknown> {
    const timeoutSec = o.timeoutSec ?? 60;
    const sbx = await this.client.create({
      name: `kip-int-${o.label ?? "call"}`.slice(0, 60),
      template: "base",
      timeoutSec: timeoutSec + 120,
      egress: o.network.length ? { mode: "allowlist", allow: o.network } : { mode: "deny" },
      metadata: { app: "kip", role: "integration" },
    });
    try {
      for (const [path, body] of Object.entries(o.files)) await sbx.files.write(`${DIR}/${path}`, body);
      await sbx.files.write("/home/sandbox/kip-bridge.cjs", BRIDGE);
      await sbx.files.write("/home/sandbox/kip-call.json", JSON.stringify({ start: o.start, request: o.request, timeoutMs: timeoutSec * 1000 }));
      const e = await sbx.exec(`node /home/sandbox/kip-bridge.cjs /home/sandbox/kip-call.json ${DIR}`, { env: o.env, timeoutMs: (timeoutSec + 10) * 1000, waitForApproval: false });
      if (e.status === "pending_approval") throw new Error(`Held by a Sandboxes policy rule (${e.approval?.reason ?? "needs approval"}).`);
      return parseBridgeOutput(e.stdout ?? "", e.stderr ?? "", e.exitCode);
    } finally {
      await sbx.destroy().catch(() => undefined);
    }
  }
}

/**
 * Runs the same bridge on this computer, in a throwaway folder. NOT isolated
 * and the network list is NOT enforced: for testing an integration you're
 * building, and only when KIP_ALLOW_UNSAFE_LOCAL_EXEC=1.
 */
export class LocalIntegrationRunner implements IntegrationRunner {
  kind = "local-dev";
  async call(o: IntegrationExec): Promise<unknown> {
    const dir = mkdtempSync(join(tmpdir(), "kip-int-"));
    try {
      const work = join(dir, "integration");
      for (const [path, body] of Object.entries(o.files)) {
        const p = join(work, path);
        if (!resolve(p).startsWith(resolve(work))) throw new Error(`Bad file path ${path}.`);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, body);
      }
      mkdirSync(work, { recursive: true });
      writeFileSync(join(dir, "bridge.cjs"), BRIDGE);
      writeFileSync(join(dir, "call.json"), JSON.stringify({ start: o.start, request: o.request, timeoutMs: (o.timeoutSec ?? 60) * 1000 }));
      return await new Promise((resolveP, reject) => {
        const p = spawn(process.execPath, [join(dir, "bridge.cjs"), join(dir, "call.json"), work], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...o.env } });
        let out = "", err = "";
        p.stdout.on("data", (d) => (out += d));
        p.stderr.on("data", (d) => (err += d));
        p.on("close", (code) => {
          try { resolveP(parseBridgeOutput(out, err, code)); } catch (e) { reject(e); }
        });
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

export function integrationRunnerFromEnv(): IntegrationRunner | null {
  if (process.env.QR_API_KEY) return new SandboxesIntegrationRunner({ apiKey: process.env.QR_API_KEY, baseUrl: process.env.QR_BASE_URL });
  if (process.env.KIP_ALLOW_UNSAFE_LOCAL_EXEC === "1") return new LocalIntegrationRunner();
  return null;
}
