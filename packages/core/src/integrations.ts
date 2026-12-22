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
import type { Risk, Tool } from "./tools/types.ts";
import { clip } from "./tools/types.ts";

export interface IntegrationConfig {
  name: string;
  /** One of the free plugins that come with Kip, e.g. "spreadsheets". Kip starts it itself; set it up with `env`. */
  use?: string;
  /** Start a local MCP server as a child process... */
  command?: string;
  args?: string[];
  /** Settings for the integration. A value like "${EMAIL_PASSWORD}" is read from Kip's .env, so passwords stay out of the config file. Header values may hold "${NAME}" too, as in "Bearer ${TOKEN}". */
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
}

export interface LoadedIntegration {
  name: string;
  tools: Tool[];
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

/** Swaps every "${NAME}" inside header values, so "Bearer ${TOKEN}" keeps the token in .env. A missing one fails loudly. */
export function headersFromEnv(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    const real = process.env[name];
    if (real === undefined) throw new Error(`The ${k} header is set to use \${${name}}, but there's no ${name} in .env.`);
    return real;
  })]));
}

/** How to start a bundled plugin: this Node, with tsx, from wherever Kip is installed. */
export function bundledPluginCommand(use: string): { command: string; args: string[] } {
  if (!(BUNDLED_PLUGINS as readonly string[]).includes(use)) {
    throw new Error(`Kip has no plugin called "${use}". The free plugins are: ${BUNDLED_PLUGINS.join(", ")}.`);
  }
  const server = fileURLToPath(new URL(`../../plugins/src/${use}.ts`, import.meta.url));
  return { command: process.execPath, args: ["--disable-warning=ExperimentalWarning", "--import", import.meta.resolve("tsx"), server] };
}

export async function loadIntegration(cfg: IntegrationConfig): Promise<LoadedIntegration> {
  const client = new Client({ name: "kip", version: "0.1.0" });
  const start = cfg.use ? bundledPluginCommand(cfg.use) : { command: cfg.command!, args: cfg.args ?? [] };
  const transport = cfg.url
    ? new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: headersFromEnv(cfg.headers ?? {}) } })
    : new StdioClientTransport({ ...start, env: { PATH: process.env.PATH ?? "", ...fromEnv(cfg.env ?? {}) }, stderr: "pipe" });
  await client.connect(transport);
  const listed = await client.listTools();
  const tools: Tool[] = listed.tools.map((t) => {
    const fullName = safeName(`${cfg.name}__${t.name}`);
    // What the integration suggests. The business's config always wins, and
    // a suggestion is only believed from Kip's own plugins or an integration
    // the config marks as trusted.
    const trusted = !!cfg.use || cfg.trustDeclaredRisk === true;
    const meta = (t._meta?.[KIP_META] ?? {}) as { risk?: unknown; label?: unknown };
    const suggested = RISKS.includes(meta.risk as Risk) ? (meta.risk as Risk) : undefined;
    // The wording of an approval card is the business's own, or a trusted integration's. An untrusted one doesn't get to word the question.
    const label = cfg.labels?.[t.name] ?? (trusted && typeof meta.label === "string" ? meta.label : undefined);
    return {
      source: cfg.name,
      risk: cfg.risk?.[t.name] ?? (trusted ? (suggested ?? (t.annotations?.readOnlyHint ? "read" : "outside")) : "outside"),
      spec: {
        name: fullName,
        description: `[${cfg.name}] ${t.description ?? t.name}`,
        input_schema: { type: "object", ...(t.inputSchema as object) } as Tool["spec"]["input_schema"],
      },
      describe: (a) =>
        label
          ? label.replace(/\{(\w+)\}/g, (_, k) => clip(String(a[k] ?? ""), 60))
          : `${cfg.name}: ${t.name} ${clip(JSON.stringify(a), 80)}`,
      async run(a) {
        const res = await client.callTool({ name: t.name, arguments: a });
        const parts = (res.content as { type: string; text?: string }[] | undefined) ?? [];
        const text = parts.map((p) => (p.type === "text" ? p.text : `[${p.type}]`)).join("\n");
        return res.isError ? `Error from ${cfg.name}: ${text}` : text || "(no output)";
      },
    };
  });
  return { name: cfg.name, tools, close: () => client.close() };
}
