// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Integrations are MCP servers. A client's custom integration (their CRM, their
// dispatch system, their accounting package) is built as a small MCP server,
// listed in kip.config.json, and its tools join Kip's with a risk level each.
// Every integration tool goes through Kip Check like any other tool.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import type { Risk, Tool } from "./tools/types.ts";
import { clip } from "./tools/types.ts";
import { manifestNote, readManifest, resolveRisk, undeclaredActions, unexpectedEnv, type IntegrationManifest } from "./manifest.ts";
import { collectFiles, integrationRunnerFromEnv, type IntegrationRunner } from "./integration-sandbox.ts";

export interface IntegrationConfig {
  name: string;
  /** One of the free plugins that come with Kip, e.g. "spreadsheets". Kip starts it itself; set it up with `env`. */
  use?: string;
  /** Start a local MCP server as a child process... */
  command?: string;
  args?: string[];
  /** Settings for the integration. A value like "${EMAIL_PASSWORD}" is read from Kip's .env, so passwords stay out of the config file. */
  env?: Record<string, string>;
  /** ...or connect to one over HTTP. */
  url?: string;
  headers?: Record<string, string>;
  /** Risk per tool name. Tools not listed default to "outside", which means they are checked and often asked about. */
  risk?: Record<string, Risk>;
  /**
   * Use the risk levels this integration declares for its own actions. Always
   * on for the plugins that come with Kip. Off by default for everything else:
   * a server that says "this only reads" is the one thing Kip can't take its
   * word for. Turn it on only for an integration you wrote or reviewed.
   */
  trustDeclaredRisk?: boolean;
  /** Plain-language label per tool for approval cards, with {arg} placeholders. */
  labels?: Record<string, string>;
  /**
   * Path to the integration's manifest (kip-integration.json), for a server
   * started with `command` or reached by `url`. With a manifest, actions it
   * doesn't list aren't loaded and settings it doesn't ask for are refused.
   */
  manifest?: string;
  /**
   * Run an outside integration in a Quiet Robot Sandbox (a Firecracker
   * microVM per call) instead of on this computer. `dir` holds the
   * integration and its kip-integration.json; the microVM can reach only the
   * hosts the manifest lists. Needs QR_API_KEY.
   */
  sandbox?: { dir: string; start?: string; timeoutSec?: number };
}

export interface LoadedIntegration {
  name: string;
  tools: Tool[];
  manifest?: IntegrationManifest;
  /** "sandbox" when it runs in a microVM, "local" for a server on this computer, "remote" over HTTP. */
  where: "sandbox" | "local" | "remote";
  /** Actions the server offered that its manifest doesn't list. They were not loaded. */
  skipped: string[];
  close(): Promise<void>;
}

const safeName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);

/** The free plugins in packages/plugins. Only these names can be used with `use`. */
export const BUNDLED_PLUGINS = ["spreadsheets", "documents", "invoices", "email", "calendar"] as const;
const RISKS: Risk[] = ["read", "draft", "compute", "change", "outside", "money"];
/** Must match KIP_META in packages/integrations. */
const KIP_META = "quietrobot.com/kip";

/** Swaps "${NAME}" values for Kip's own environment variables (from .env). A missing one fails loudly. */
export function fromEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).map(([k, v]) => {
    const m = typeof v === "string" ? v.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/) : null;
    if (!m) return [k, v];
    const real = process.env[m[1]];
    if (real === undefined) throw new Error(`${k} is set to \${${m[1]}}, but there's no ${m[1]} in .env.`);
    return [k, real];
  }));
}

/** How to start a bundled plugin: this Node, with tsx, from wherever Kip is installed. */
export function bundledPluginCommand(use: string): { command: string; args: string[] } {
  if (!(BUNDLED_PLUGINS as readonly string[]).includes(use)) {
    throw new Error(`Kip has no plugin called "${use}". The free plugins are: ${BUNDLED_PLUGINS.join(", ")}.`);
  }
  const server = fileURLToPath(new URL(`../../plugins/src/${use}.ts`, import.meta.url));
  return { command: process.execPath, args: ["--disable-warning=ExperimentalWarning", "--import", import.meta.resolve("tsx"), server] };
}

interface ListedTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean };
  _meta?: Record<string, unknown>;
}

type CallResult = { content?: unknown; isError?: boolean };

export async function loadIntegration(cfg: IntegrationConfig, opts: { runner?: IntegrationRunner | null } = {}): Promise<LoadedIntegration> {
  if (cfg.sandbox && (cfg.use || cfg.command || cfg.url)) throw new Error(`Integration ${cfg.name}: use "sandbox" on its own, without "use", "command" or "url".`);
  const manifestPath = cfg.sandbox ? join(resolve(cfg.sandbox.dir), "kip-integration.json") : cfg.manifest;
  const manifest = manifestPath ? readManifest(manifestPath) : undefined;
  const env = fromEnv(cfg.env ?? {});
  if (manifest) {
    const extra = unexpectedEnv(manifest, env);
    if (extra.length) throw new Error(`Integration ${cfg.name}: its manifest doesn't ask for ${extra.join(", ")}, so Kip won't pass ${extra.length > 1 ? "them" : "it"}. Remove ${extra.length > 1 ? "them" : "it"} from "env", or add ${extra.length > 1 ? "them" : "it"} to the manifest's "secrets" or "settings".`);
  }

  let list: () => Promise<ListedTool[]>;
  let call: (name: string, args: Record<string, unknown>) => Promise<CallResult>;
  let close: () => Promise<void> = async () => undefined;
  let where: LoadedIntegration["where"];

  if (cfg.sandbox) {
    const runner = opts.runner !== undefined ? opts.runner : integrationRunnerFromEnv();
    if (!runner) throw new Error(`Integration ${cfg.name} runs in a Sandbox, and no Sandboxes account is set up. Set QR_API_KEY.`);
    const start = cfg.sandbox.start ?? manifest!.start;
    if (!start) throw new Error(`Integration ${cfg.name}: say how to start it with "start" in its manifest.`);
    const files = collectFiles(cfg.sandbox.dir, manifest!.files);
    const base = { files, start, env, network: manifest!.network, timeoutSec: cfg.sandbox.timeoutSec, label: safeName(cfg.name) };
    list = async () => ((await runner.call({ ...base, request: { method: "tools/list" } })) as { tools: ListedTool[] }).tools ?? [];
    call = async (name, args) => (await runner.call({ ...base, request: { method: "tools/call", name, arguments: args } })) as CallResult;
    where = "sandbox";
  } else {
    const client = new Client({ name: "kip", version: "0.1.0" });
    const startCmd = cfg.use ? bundledPluginCommand(cfg.use) : { command: cfg.command!, args: cfg.args ?? [] };
    const transport = cfg.url
      ? new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers ?? {} } })
      : new StdioClientTransport({ ...startCmd, env: { PATH: process.env.PATH ?? "", ...env }, stderr: "pipe" });
    await client.connect(transport);
    list = async () => (await client.listTools()).tools as ListedTool[];
    call = async (name, args) => (await client.callTool({ name, arguments: args })) as CallResult;
    close = () => client.close();
    where = cfg.url ? "remote" : "local";
  }

  const listed = await list();
  const skipped = manifest ? undeclaredActions(manifest, listed.map((t) => t.name)) : [];
  // The business vouches for it: one of Kip's own plugins, or marked trusted.
  const trusted = !!cfg.use || cfg.trustDeclaredRisk === true;
  // A sandbox with no internet: whatever the action does, nothing leaves the microVM.
  const enforced = where === "sandbox" && manifest!.network.length === 0;

  const tools: Tool[] = listed.filter((t) => !skipped.includes(t.name)).map((t) => {
    const fullName = safeName(`${cfg.name}__${t.name}`);
    const meta = (t._meta?.[KIP_META] ?? {}) as { risk?: unknown; label?: unknown };
    const m = manifest?.actions[t.name];
    const suggested = m?.risk ?? (RISKS.includes(meta.risk as Risk) ? (meta.risk as Risk) : undefined);
    const label = cfg.labels?.[t.name] ?? m?.label ?? (typeof meta.label === "string" ? meta.label : undefined);
    const note = manifestNote(m);
    return {
      source: cfg.name,
      risk: resolveRisk({ configRisk: cfg.risk?.[t.name], declared: suggested, readOnlyHint: t.annotations?.readOnlyHint, trusted, enforced }),
      spec: {
        name: fullName,
        description: `[${cfg.name}] ${t.description ?? t.name}`,
        input_schema: { type: "object", ...(t.inputSchema as object) } as Tool["spec"]["input_schema"],
      },
      describe: (a) =>
        (label
          ? label.replace(/\{(\w+)\}/g, (_, k) => clip(String(a[k] ?? ""), 60))
          : `${cfg.name}: ${t.name} ${clip(JSON.stringify(a), 80)}`) + note,
      async run(a) {
        let res: CallResult;
        try {
          res = await call(t.name, a);
        } catch (err) {
          return `Error from ${cfg.name}: ${(err as Error).message}`;
        }
        const parts = (res.content as { type: string; text?: string }[] | undefined) ?? [];
        const text = parts.map((p) => (p.type === "text" ? p.text : `[${p.type}]`)).join("\n");
        return res.isError ? `Error from ${cfg.name}: ${text}` : text || "(no output)";
      },
    };
  });
  return { name: cfg.name, tools, manifest, where, skipped, close };
}
