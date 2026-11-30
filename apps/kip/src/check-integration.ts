// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// Checks an integration before you share it or turn it on:
//
//   npm run check:integration -- ./my-integration
//
// Reads its kip-integration.json, starts it the way Kip would (in a Sandbox
// with QR_API_KEY, or on this computer with KIP_ALLOW_UNSAFE_LOCAL_EXEC=1),
// and shows each action with the risk level Kip will use and why.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadIntegration, readManifest, integrationRunnerFromEnv } from "@quietrobot/kip-core";

const dir = process.argv[2];
if (!dir || !existsSync(join(dir, "kip-integration.json"))) {
  console.error("Usage: npm run check:integration -- <folder with kip-integration.json>");
  process.exit(2);
}
let manifest;
try {
  manifest = readManifest(join(dir, "kip-integration.json"));
} catch (err) {
  console.error(`✗ ${(err as Error).message}`);
  process.exit(1);
}
console.log(`✓ Manifest is valid: ${manifest.name} ${manifest.version}`);
console.log(`  Internet: ${manifest.network.length ? manifest.network.join(", ") : "none"}`);
console.log(`  Needs: ${[...manifest.secrets, ...manifest.settings].join(", ") || "nothing"}`);

const runner = integrationRunnerFromEnv();
if (!runner) {
  console.log("\nTo start it and list its actions, set QR_API_KEY (runs in a Sandbox) or KIP_ALLOW_UNSAFE_LOCAL_EXEC=1 (runs here).");
  process.exit(0);
}
// Placeholder values so the check can start without real passwords.
const env = Object.fromEntries([...manifest.secrets, ...manifest.settings].map((k) => [k, process.env[k] ?? "check"]));
try {
  const loaded = await loadIntegration({ name: manifest.name, sandbox: { dir: resolve(dir) }, env }, { runner });
  console.log(`✓ Started it ${runner.kind === "sandboxes" ? "in a Sandbox" : "on this computer (not isolated)"} and found ${loaded.tools.length} action(s):\n`);
  const why = manifest.network.length
    ? "it can reach the internet, so Kip treats anything below outside as outside"
    : "no internet, so nothing can leave the Sandbox and the declared level is used";
  for (const t of loaded.tools) {
    const short = t.spec.name.slice(manifest.name.length + 2);
    const declared = manifest.actions[short]?.risk;
    console.log(`  ${short.padEnd(24)} declared ${String(declared).padEnd(8)} Kip uses ${t.risk}`);
  }
  console.log(`\n  (${why}; a business can still set "risk" for each action itself)`);
  if (loaded.skipped.length) {
    console.log(`\n✗ Not in the manifest, so Kip won't load them: ${loaded.skipped.join(", ")}`);
    process.exit(1);
  }
  const missing = Object.keys(manifest.actions).filter((a) => !loaded.tools.some((t) => t.spec.name.endsWith(`__${a}`)));
  if (missing.length) console.log(`\n! In the manifest but the server doesn't offer them: ${missing.join(", ")}`);
} catch (err) {
  console.error(`✗ ${(err as Error).message}`);
  process.exit(1);
}
