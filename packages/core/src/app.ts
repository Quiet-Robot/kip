// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Puts the pieces together from one config file.
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { resolve } from "node:path";
import { Audit } from "./audit.ts";
import { Decider } from "./decide.ts";
import { Checker, DEFAULT_POLICY, TOOL_MODES, type Policy, type ToolMode } from "./checker.ts";
import { DataRules, DEFAULT_RULES, type DataRule } from "./datarules.ts";
import { all, now, one, openDb, run, type Db } from "./db.ts";
import { Engine } from "./engine.ts";
import { loadIntegration, type IntegrationConfig, type LoadedIntegration } from "./integrations.ts";
import { askKip, type Job } from "./jobs.ts";
import { loadJobFiles } from "./jobfiles.ts";
import type { IntegrationRunner } from "./integration-sandbox.ts";
import { Models, type ModelConfig } from "./models.ts";
import { sandboxFromEnv, type SandboxRunner } from "./sandbox.ts";
import { DecisionShare, shareFromEnv, type ShareConfig } from "./sharing.ts";
import { builtinTools, indexFolder, type Mailer } from "./tools/builtin.ts";
import type { Tool } from "./tools/types.ts";
import { reviewerFrom, type Reviewer } from "./reviewer.ts";
import { fastFrom, type FastChecker } from "./fast.ts";

export interface KipConfig {
  business: { name: string };
  /** Where Kip keeps its database. Default ./data */
  dataDir?: string;
  /** A folder of the business's documents to index for search. */
  documents?: string;
  models: ModelConfig;
  policy?: Partial<Policy>;
  /** Replaces the default data rules when given. */
  dataRules?: DataRule[];
  integrations?: IntegrationConfig[];
  /** Jobs that run on their own, e.g. { "job": "followups", "everyMinutes": 1440 } */
  schedules?: { job: string; everyMinutes: number; input?: Record<string, string> }[];
  /** Jobs that may be started by a web form or another system: job id -> secret token. */
  webhooks?: Record<string, string>;
  /** Modules exporting extra `jobs`, `tools` and/or a `reviewer` (e.g. a private package of ready-made jobs). Loaded by the server. */
  plugins?: string[];
  /**
   * Job files: Markdown files (or folders of them) that each describe a job
   * without code. See docs/BUILDING.md.
   */
  jobFiles?: string[];
  /**
   * Refuse any integration that would run someone else's code on this
   * computer: only Kip's own plugins, "sandbox" integrations and "url"
   * integrations may start. Hosted Kip turns this on.
   */
  sandboxOutsideCode?: boolean;
  /**
   * Set by `kip demo`: shows a demo banner. "scripted" means a stand-in plays the
   * AI model; "live" means the demo is using Claude with your API key.
   */
  demo?: boolean | "scripted" | "live";
  /** Show how much AI each piece of work used. On by default; a public demo turns it off. */
  showUsage?: boolean;
}

export interface Kip {
  config: KipConfig;
  db: Db;
  audit: Audit;
  engine: Engine;
  checker: Checker;
  /** Kip Decide: answers your own code's multiple-choice questions (see decide.ts). */
  decider: Decider;
  /** Sharing Kip Check decisions with Quiet Robot; null when off (the default). */
  share: DecisionShare | null;
  rules: DataRules;
  models: Models;
  integrations: LoadedIntegration[];
  /** The owner's choice for one action on the Rules page. Saved, logged, and used from the next check on. */
  setToolMode(tool: string, mode: ToolMode, by: string): { ok: boolean; message: string };
  tick(): Promise<void>;
  close(): Promise<void>;
}

export function loadConfig(path: string): KipConfig {
  if (!existsSync(path)) throw new Error(`No config at ${path}. Copy kip.config.example.json to get started.`);
  const raw = JSON.parse(readFileSync(path, "utf8"));
  // Secrets come from the environment, never the config file.
  raw.models ??= {};
  const hasKey = !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || raw.models.cloud?.apiKey);
  if (hasKey) raw.models.cloud ??= {};
  else delete raw.models.cloud; // no key: don't pretend Claude is available
  if (process.env.KIP_LOCAL_MODEL_URL) raw.models.local = { model: process.env.KIP_LOCAL_MODEL ?? "local", baseURL: process.env.KIP_LOCAL_MODEL_URL, ...(raw.models.local ?? {}) };
  return raw as KipConfig;
}

export async function createKip(config: KipConfig, opts: { jobs?: Job[]; extraTools?: Tool[]; sandbox?: SandboxRunner; mailer?: Mailer; dbPath?: string; share?: ShareConfig | null; fetch?: typeof fetch;
  /** Used instead of the reviewer policy.reviewer describes, when policy.reviewer is on (a plugin's private model, say). */
  reviewer?: Reviewer; fast?: FastChecker;
  /** Watch the documents folder for changes (on by default). Off, changes are still picked up on each tick. */
  watchDocuments?: boolean;
  /** Where "sandbox" integrations run. Default: Quiet Robot Sandboxes with QR_API_KEY. */
  integrationRunner?: IntegrationRunner | null } = {}): Promise<Kip> {
  const dataDir = resolve(config.dataDir ?? "./data");
  const db = openDb(opts.dbPath ?? resolve(dataDir, "kip.db"));
  const audit = new Audit(db);
  const rules = new DataRules(config.dataRules ?? DEFAULT_RULES);
  const models = new Models(config.models ?? {});
  const contacts = () => {
    const rows = all<{ email: string | null; phone: string | null }>(db, "select email, phone from contacts where verified = 1");
    return { emails: rows.flatMap((r) => (r.email ? [r.email] : [])), phones: rows.flatMap((r) => (r.phone ? [r.phone] : [])) };
  };
  const checker = new Checker(models, rules, { ...DEFAULT_POLICY, ...(config.policy ?? {}) }, contacts);
  const sandbox = opts.sandbox ?? sandboxFromEnv();

  const integrations: LoadedIntegration[] = [];
  for (const ic of config.integrations ?? []) {
    try {
      if (config.sandboxOutsideCode && ic.command && !ic.use) throw new Error(`This Kip only runs outside code in a Sandbox. Move ${ic.name} to "sandbox", or connect to it by "url".`);
      const loaded = await loadIntegration(ic, { runner: opts.integrationRunner });
      integrations.push(loaded);
      audit.log("integration.connected", {
        name: ic.name, where: loaded.where,
        ...(loaded.manifest ? { version: loaded.manifest.version, network: loaded.manifest.network } : {}),
        ...(loaded.skipped.length ? { skipped: loaded.skipped } : {}),
      }, { actor: "system" });
    } catch (err) {
      audit.log("integration.failed", { name: ic.name, error: (err as Error).message.slice(0, 300) }, { actor: "system" });
    }
  }
  const canRunCode = !!opts.sandbox || !!process.env.QR_API_KEY || process.env.KIP_ALLOW_UNSAFE_LOCAL_EXEC === "1";
  const tools = [...builtinTools({ mailer: opts.mailer, canRunCode }), ...(opts.extraTools ?? []), ...integrations.flatMap((i) => i.tools)];
  const jobs = [askKip, ...(opts.jobs ?? []), ...loadJobFiles((config.jobFiles ?? []).map((p) => resolve(p)))];
  const ids = new Set<string>();
  for (const j of jobs) {
    if (ids.has(j.id)) throw new Error(`Two jobs use the id "${j.id}". Rename one.`);
    ids.add(j.id);
  }
  // A rule whose own examples come out wrong stops Kip here, before it decides anything.
  checker.checkExamples(tools);
  checker.reviewer = checker.reviewerSettings.on ? (opts.reviewer ?? reviewerFrom(checker.reviewerSettings, models, process.env, opts.fetch)) : null;
  checker.fast = checker.fastSettings.on ? (opts.fast ?? fastFrom(checker.fastSettings, process.env, opts.fetch)) : null;
  if (checker.fast) audit.log("fast.on", { fast: checker.fast.name, where: checker.fast.where, shadow: checker.fastSettings.shadow, allowAt: checker.fastSettings.allowAt, askAt: checker.fastSettings.askAt }, { actor: "system" });
  if (checker.reviewer) audit.log("reviewer.on", { reviewer: checker.reviewer.name, where: checker.reviewer.where, mayApprove: checker.reviewerSettings.mayApprove, mayDeny: checker.reviewerSettings.mayDeny }, { actor: "system" });

  // The documents folder is read at start, again within a few seconds of a
  // change (where the system reports changes), and on every tick as a backup.
  // Only new, changed and removed files are read; the rest are left as they are.
  const docsFolder = config.documents ? resolve(config.documents) : null;
  let indexing: Promise<void> | null = null, again = false;
  async function refreshDocuments(first = false) {
    if (!docsFolder || !existsSync(docsFolder)) return;
    if (indexing) { again = true; return indexing; }
    indexing = (async () => {
      do {
        again = false;
        const r = await indexFolder(db, docsFolder);
        if (first || r.indexed || r.removed) audit.log("documents.indexed", r, { actor: "system" });
        first = false;
      } while (again);
    })().finally(() => { indexing = null; });
    return indexing;
  }
  await refreshDocuments(true);
  let watcher: FSWatcher | null = null, debounce: NodeJS.Timeout | undefined;
  if (docsFolder && existsSync(docsFolder) && opts.watchDocuments !== false) {
    try {
      watcher = watch(docsFolder, { recursive: true }, () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => { refreshDocuments().catch(() => undefined); }, 2000);
      });
      watcher.on("error", () => { watcher?.close(); watcher = null; });
    } catch { watcher = null; /* no change reports here: the tick still picks changes up */ }
  }

  // Off unless the owner set KIP_SHARE_URL and KIP_SHARE_TOKEN (docs/SHARING.md).
  const shareConfig = opts.share !== undefined ? opts.share : shareFromEnv();
  const share = shareConfig ? new DecisionShare(db, rules, config.business.name, shareConfig, opts.fetch) : null;
  if (share) audit.log("sharing.on", { url: new URL(shareConfig!.url).host }, { actor: "system" });

  const engine = new Engine({ db, audit, models, checker, rules, sandbox, tools, jobs, businessName: config.business.name, share });

  // The owner's choices from the Rules page override the config, per action.
  const loadToolModes = () => {
    const modes: Record<string, ToolMode> = {};
    for (const r of all<{ tool: string; mode: string }>(db, "select tool, mode from tool_rules")) {
      if ((TOOL_MODES as string[]).includes(r.mode)) modes[r.tool] = r.mode as ToolMode;
    }
    checker.applyToolModes(modes);
  };
  loadToolModes();
  function setToolMode(tool: string, mode: ToolMode, by: string) {
    if (!tools.some((t) => t.spec.name === tool)) return { ok: false, message: `Kip has no action called "${tool}".` };
    if (!TOOL_MODES.includes(mode)) return { ok: false, message: "Pick decide, ask or off." };
    const before = checker.modeOf(tool);
    if (before === mode) return { ok: true, message: "No change." };
    run(db, "insert into tool_rules (tool, mode, changed_by, changed_at) values (?,?,?,?) on conflict(tool) do update set mode = excluded.mode, changed_by = excluded.changed_by, changed_at = excluded.changed_at", tool, mode, by, now());
    loadToolModes();
    audit.log("rules.changed", { tool, from: before, to: mode }, { actor: `person:${by}` });
    return { ok: true, message: "Saved." };
  }

  // Schedules from config. Each keeps its own clock in the database.
  for (const s of config.schedules ?? []) {
    const id = `sch_${s.job}`;
    if (!one(db, "select id from schedules where id = ?", id)) {
      run(db, "insert into schedules (id, job, every_minutes, input, next_run_at) values (?,?,?,?,?)", id, s.job, s.everyMinutes, JSON.stringify(s.input ?? {}), now());
    } else {
      run(db, "update schedules set every_minutes = ?, input = ? where id = ?", s.everyMinutes, JSON.stringify(s.input ?? {}), id);
    }
  }

  async function tick() {
    await refreshDocuments().catch(() => undefined);
    if (share) await share.flush().catch(() => 0);
    const due = all<{ id: string; job: string; every_minutes: number; input: string }>(db, "select * from schedules where enabled = 1 and next_run_at <= ?", now());
    for (const s of due) {
      run(db, "update schedules set last_run_at = ?, next_run_at = ? where id = ?", now(), new Date(Date.now() + s.every_minutes * 60_000).toISOString(), s.id);
      if (!engine.job(s.job)) continue;
      await engine.start({ jobId: s.job, input: JSON.parse(s.input), mode: "background", actor: "schedule" });
    }
  }

  engine.resumeAll();
  return {
    config, db, audit, engine, checker, decider: new Decider(models, rules, checker.policy.threshold), share, rules, models, integrations, tick, setToolMode,
    async close() {
      clearTimeout(debounce);
      watcher?.close();
      await indexing?.catch(() => undefined);
      for (const i of integrations) await i.close().catch(() => undefined);
      db.close();
    },
  };
}
