// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Kip integration kit. A client's custom integration is a small MCP server:
// describe each action, say whether it only reads, and write the handler.
// Kip connects to it, shows each action on approval cards in plain words, and
// runs every call through Kip Check.
//
//   import { defineIntegration } from "@quietrobot/kip-integrations";
//   defineIntegration({ name: "acme-crm", actions: [...] }).serveStdio();
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { z, ZodRawShape } from "zod";

/** Kip's risk levels (see the README). */
export type Risk = "read" | "draft" | "compute" | "change" | "outside" | "money";

/** Where an action's suggested risk and label travel in its MCP tool listing. */
export const KIP_META = "quietrobot.com/kip";

export interface Action<S extends ZodRawShape> {
  name: string;
  description: string;
  input: S;
  /** true: only looks things up. Kip treats it as a "read" and never asks. */
  readOnly?: boolean;
  /** true: removes or overwrites data. Hint for Kip's setup; it still checks every call. */
  destructive?: boolean;
  /**
   * Kip's risk level for this action, used when the business's config doesn't
   * set one. Leave it out and Kip uses "read" for readOnly actions and
   * "outside" (the most careful choice short of "money") for everything else.
   */
  risk?: Risk;
  /** Plain words for the approval card, with {arg} placeholders, e.g. "Add a row to {file}". */
  label?: string;
  handler(args: z.infer<z.ZodObject<S>>): Promise<string | object> | string | object;
}

export interface IntegrationSpec {
  name: string;
  version?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  actions: Action<any>[];
}

/** Helps keep types when declaring an action in its own file. */
export function action<S extends ZodRawShape>(a: Action<S>): Action<S> {
  return a;
}

export function defineIntegration(spec: IntegrationSpec) {
  const server = new McpServer({ name: spec.name, version: spec.version ?? "0.1.0" });
  for (const a of spec.actions) {
    server.registerTool(a.name, {
      description: a.description,
      inputSchema: a.input,
      annotations: { readOnlyHint: !!a.readOnly, destructiveHint: !!a.destructive },
      ...(a.risk || a.label ? { _meta: { [KIP_META]: { ...(a.risk ? { risk: a.risk } : {}), ...(a.label ? { label: a.label } : {}) } } } : {}),
    }, async (args: Record<string, unknown>) => {
      try {
        const out = await a.handler(args as never);
        return { content: [{ type: "text" as const, text: typeof out === "string" ? out : JSON.stringify(out, null, 2) }] };
      } catch (err) {
        return { content: [{ type: "text" as const, text: (err as Error).message }], isError: true };
      }
    });
  }
  return {
    server,
    async serveStdio() {
      await server.connect(new StdioServerTransport());
    },
  };
}
