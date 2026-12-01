// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import type { Db } from "../db.ts";
import type { Audit } from "../audit.ts";
import type { ToolSpec } from "../models.ts";
import type { SandboxRunner } from "../sandbox.ts";

/**
 * How much a tool can change the world. The checker's fixed rules key off this.
 *
 *   read      looks something up (documents, contacts, prices). Never asks.
 *   draft     writes something only the owner sees (a draft email, a note). Never asks.
 *   compute   runs code in an isolated Sandbox with no internet. Never asks.
 *   change    changes the business's own records (save a contact, set a reminder).
 *             Checked against the owner's request; asks when not covered.
 *   outside   reaches someone or something outside (send an email, call a client's
 *             app). Checked against the owner's request; always asks in background work.
 *   money     moves money or signs something. Asks every time, unless the owner
 *             turned on the policy engine's money rules and every money check passes.
 */
export type Risk = "read" | "draft" | "compute" | "change" | "outside" | "money";

export interface ToolContext {
  db: Db;
  audit: Audit;
  runId: string;
  sandbox: SandboxRunner;
  config: Record<string, unknown>;
  /** The owner's own words for this run (what can grant permission). */
  ownerText: string[];
  mode: "owner" | "background";
  /** Set when a person approved this exact action on its approval card. */
  approvedBy?: string;
}

export interface Tool {
  spec: ToolSpec;
  risk: Risk;
  /** One plain sentence for the approval card, e.g. "Email sara@acme.com: Your quote". */
  describe(args: Record<string, unknown>): string;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
  /** Where the tool came from: "built-in" or an integration name. */
  source?: string;
  /**
   * Extra argument names that say where this action goes (beyond the usual
   * to, cc, email, phone...). The grounding check reads these too.
   */
  recipientArgs?: string[];
  /**
   * This action saves an address that later counts as a known recipient
   * (a contact's email or phone). Changing one is grounded like a send.
   */
  savesRecipient?: boolean;
  /**
   * Extra argument names that hold a shell command (beyond command, cmd and
   * script). Command tests in the owner's rules read these too.
   */
  commandArgs?: string[];
}

export function defineTool(t: Tool): Tool {
  return { source: "built-in", ...t };
}

export const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : v == null ? fallback : String(v));
export const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
