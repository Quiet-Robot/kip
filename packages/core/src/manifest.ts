// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The integration manifest (kip-integration.json): what an outside integration
// says about itself before Kip runs it. Which actions it has, what each one
// reads, writes and sends, which websites it contacts and which settings and
// passwords it needs.
//
// A manifest is a promise, not proof. Kip uses it in three ways, all of which
// only make Kip MORE careful:
//
//   1. An action the manifest doesn't list is not loaded at all.
//   2. Only the settings and passwords the manifest names are passed to the
//      integration, so a server can't quietly read others.
//   3. A risk level the manifest declares is used only when it is stricter
//      than Kip's default ("outside"), or when the claim can be enforced:
//      the integration runs in a Sandbox with no internet, so nothing it does
//      can leave the microVM. Everywhere else a lower claim needs the
//      business's own "risk" or "trustDeclaredRisk" in kip.config.json.
//
// Run in a Sandbox, the network list is also enforced: the microVM can reach
// only the hosts listed there.
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import type { Risk } from "./tools/types.ts";

export const RISK_ORDER: Risk[] = ["read", "draft", "compute", "change", "outside", "money"];

/** The more careful of two risk levels. */
export const stricter = (a: Risk, b: Risk): Risk => (RISK_ORDER.indexOf(a) >= RISK_ORDER.indexOf(b) ? a : b);

const riskSchema = z.enum(["read", "draft", "compute", "change", "outside", "money"]);
const words = z.array(z.string().min(1).max(200)).max(20);
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "settings and secrets are environment variable names, like WEATHER_API_KEY");
const host = z.string().regex(/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i, "network entries are host names, like api.example.com or *.example.com");

export const manifestSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "name: lowercase letters, digits and dashes, up to 40"),
  version: z.string().min(1).max(40),
  description: z.string().min(1).max(300),
  author: z.string().max(120).optional(),
  homepage: z.string().url().optional(),
  license: z.string().max(60).optional(),
  /** Host names the integration contacts. [] means it never uses the internet. */
  network: z.array(host).max(50),
  /** Passwords and keys it needs, by name. Their values come from Kip's .env. */
  secrets: z.array(envName).max(30).default([]),
  /** Plain settings it reads (a folder, a city, an account number). */
  settings: z.array(envName).max(30).default([]),
  /** Files to copy into the Sandbox, relative to the manifest. Default: the whole folder, minus .git. */
  files: z.array(z.string().min(1)).max(50).optional(),
  /** How to start the server inside the Sandbox, e.g. "node dist/server.mjs". */
  start: z.string().min(1).max(300).optional(),
  actions: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), z.object({
    risk: riskSchema,
    /** Plain words for the approval card, with {arg} placeholders. */
    label: z.string().max(200).optional(),
    /** What it looks at, in plain words: "your price list", "weather forecasts". */
    reads: words.default([]),
    /** What it changes: "rows in your jobs sheet". */
    writes: words.default([]),
    /** What it sends and to whom: "a text message to the customer". */
    sends: words.default([]),
  }).strict()).refine((a) => Object.keys(a).length > 0, "actions: list at least one action"),
}).strict();

export type IntegrationManifest = z.infer<typeof manifestSchema>;
export type ManifestAction = IntegrationManifest["actions"][string];

export class ManifestError extends Error {}

export function parseManifest(json: unknown, where = "kip-integration.json"): IntegrationManifest {
  const r = manifestSchema.safeParse(json);
  if (!r.success) {
    const first = r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`).join("; ");
    throw new ManifestError(`${where} isn't valid: ${first}`);
  }
  const m = r.data;
  for (const [name, a] of Object.entries(m.actions)) {
    // An action that says it sends something can't also claim to stay inside.
    if (a.sends.length && RISK_ORDER.indexOf(a.risk) < RISK_ORDER.indexOf("outside")) {
      throw new ManifestError(`${where}: action "${name}" sends ${a.sends[0]}, so its risk must be "outside" or "money", not "${a.risk}".`);
    }
    if (a.writes.length && RISK_ORDER.indexOf(a.risk) < RISK_ORDER.indexOf("change")) {
      throw new ManifestError(`${where}: action "${name}" writes ${a.writes[0]}, so its risk must be "change" or stricter, not "${a.risk}".`);
    }
  }
  return m;
}

export function readManifest(path: string): IntegrationManifest {
  if (!existsSync(path)) throw new ManifestError(`There's no manifest at ${path}.`);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new ManifestError(`${path} isn't valid JSON: ${(err as Error).message}`);
  }
  return parseManifest(json, path);
}

/** Every action the server lists must be in the manifest. Returns the ones that aren't, so Kip can skip them. */
export function undeclaredActions(m: IntegrationManifest, listed: string[]): string[] {
  return listed.filter((n) => !(n in m.actions));
}

/** Settings in kip.config.json the manifest doesn't ask for. Kip refuses to start the integration with these. */
export function unexpectedEnv(m: IntegrationManifest, env: Record<string, string>): string[] {
  const allowed = new Set([...m.secrets, ...m.settings]);
  return Object.keys(env).filter((k) => !allowed.has(k));
}

/**
 * The risk Kip uses for one action of an outside integration.
 *
 *   configRisk   the business's own "risk" in kip.config.json: always wins.
 *   trusted      a bundled plugin, or "trustDeclaredRisk": the business vouches for it.
 *   enforced     runs in a Sandbox with no internet: nothing can leave, so a
 *                lower claim can be believed.
 */
export function resolveRisk(opts: { configRisk?: Risk; declared?: Risk; readOnlyHint?: boolean; trusted: boolean; enforced: boolean }): Risk {
  if (opts.configRisk) return opts.configRisk;
  const fallback: Risk = "outside";
  if (opts.trusted || opts.enforced) return opts.declared ?? (opts.readOnlyHint ? "read" : fallback);
  // Untrusted: a declared level counts only when it is more careful.
  return opts.declared ? stricter(opts.declared, fallback) : fallback;
}

/** One line for the approval card about what this action does, from the manifest. */
export function manifestNote(a: ManifestAction | undefined): string {
  if (!a) return "";
  const parts = [a.sends.length ? `sends ${a.sends.join(", ")}` : "", a.writes.length ? `changes ${a.writes.join(", ")}` : ""].filter(Boolean);
  return parts.length ? ` (${parts.join("; ")})` : "";
}
