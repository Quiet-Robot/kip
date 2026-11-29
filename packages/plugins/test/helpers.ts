// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadIntegration, type IntegrationConfig } from "../../core/src/index.ts";

export const tempDir = (name: string) => mkdtempSync(join(tmpdir(), `kip-${name}-`));

/** Starts a bundled plugin the way Kip does and gives back its tools by short name. */
export async function startPlugin(use: string, env: Record<string, string>, extra: Partial<IntegrationConfig> = {}) {
  const p = await loadIntegration({ name: use, use, env, ...extra });
  const byName = Object.fromEntries(p.tools.map((t) => [t.spec.name.slice(use.length + 2), t]));
  const call = (tool: string, args: Record<string, unknown> = {}) => {
    const t = byName[tool];
    if (!t) throw new Error(`no tool ${tool}; have ${Object.keys(byName).join(", ")}`);
    return t.run(args, {} as never);
  };
  return { ...p, byName, call };
}
