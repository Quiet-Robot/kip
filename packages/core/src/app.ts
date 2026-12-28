// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Puts the pieces together from one config file.
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { resolve } from "node:path";
import { Audit } from "./audit.ts";
import { Decider } from "./decide.ts";
import { PaymentHistory } from "./money.ts";
import { Checker, DEFAULT_POLICY, TOOL_MODES, type Policy, type ToolMode } from "./checker.ts";
import { DataRules, DEFAULT_RULES, type DataRule } from "./datarules.ts";
import { all, now, one, openDb, run, type Db } from "./db.ts";
import { Engine } from "./engine.ts";
import { loadIntegration, type IntegrationConfig, type LoadedIntegration } from "./integrations.ts";
import { askKip, type Job } from "./jobs.ts";
import { Models, type ModelConfig, type RouteConfig } from "./models.ts";
import { KeyStore, PICKER_PROVIDERS, addressOf, isLocalProvider, keyFingerprint, keyName, loadSaved, storeSaved, toModelConfig, type ModelChoice, type SavedModels } from "./modelsettings.ts";
import { backendReady, keyEnvName, ModelConfigError, providerId, type BackendConfig } from "./providers.ts";
import { sandboxFromEnv, type SandboxRunner } from "./sandbox.ts";
import { DecisionShare, shareFromEnv, type ShareConfig } from "./sharing.ts";
import { builtinTools, indexFolder, type Mailer } from "./tools/builtin.ts";
import type { Tool } from "./tools/types.ts";
import { reviewerFrom, type Reviewer } from "./reviewer.ts";
import { fastFrom, fastPolicyFromEnv, type FastChecker } from "./fast.ts";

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
  /** Whether Kip sends approved email itself. If not, approved email waits in the Outbox for a person to send. */
  sendsEmail: boolean;
  rules: DataRules;
  models: Models;
  integrations: LoadedIntegration[];
  /** The AI model page: what's saved, and changing it. */
  modelSettings: ModelSettings;
  /** The owner's choice for one action on the Rules page. Saved, logged, and used from the next check on. */
  setToolMode(tool: string, mode: ToolMode, by: string): { ok: boolean; message: string };
  tick(): Promise<void>;
  close(): Promise<void>;
}

export interface ModelSettings {
  /** Set by a host that manages this Kip's AI (KIP_MODELS_MANAGED=1); the page is then read-only. */
  managed: boolean;
  /** False when KIP_SECRET isn't set, so keys can't be saved. */
  canSaveKeys: boolean;
  /** Why a saved choice couldn't be used at start, if it couldn't. */
  problem: string | null;
  saved(): SavedModels | null;
  /** Whether a key is saved for this choice, as "…abcd" (never more), or null. */
  keyHint(c: Pick<ModelChoice, "provider" | "baseURL">): string | null;
  /** A saved key, for a test call made from the page. Never sent to the browser. */
  keyFor(c: Pick<ModelChoice, "provider" | "baseURL">): string | null;
  /** Saves and switches to a choice. `newKeys` are keys typed just now, by keyName. */
  apply(choice: Pick<SavedModels, "worker" | "checker">, newKeys: Record<string, string>, by: string): { ok: boolean; message: string };
  /** Forgets the saved choice and goes back to kip.config.json. Saved keys stay. */
  reset(by: string): { ok: boolean; message: string };
}

export function loadConfig(path: string): KipConfig {
  if (!existsSync(path)) throw new Error(`No config at ${path}. Copy kip.config.example.json to get started.`);
  const raw = JSON.parse(readFileSync(path, "utf8"));
  // Secrets come from the environment, never the config file.
  raw.models ??= {};
  const env = process.env;
  // Quick setup from .env alone: KIP_MODEL_PROVIDER=xai and KIP_MODEL=grok-4, say.
  // A host can also give the address and key (a hosted Kip gets its gateway's, never a real key).
  if (env.KIP_MODEL_PROVIDER || env.KIP_MODEL) {
    raw.models.cloud = {
      ...(raw.models.cloud ?? {}),
      ...(env.KIP_MODEL_PROVIDER ? { provider: env.KIP_MODEL_PROVIDER } : {}),
      ...(env.KIP_MODEL ? { model: env.KIP_MODEL } : {}),
      ...(env.KIP_MODEL_BASE_URL ? { baseURL: env.KIP_MODEL_BASE_URL } : {}),
      ...(env.KIP_MODEL_API_KEY ? { apiKeyEnv: "KIP_MODEL_API_KEY" } : {}),
      ...(env.KIP_CHECKER_MODEL ? { deciderModel: env.KIP_CHECKER_MODEL } : {}),
    };
  }
  const cloud = raw.models.cloud as RouteConfig | undefined;
  if (providerId(cloud?.provider) === "anthropic") {
    // Claude, the default: on when there is a key.
    if (backendReady(cloud ?? {}, env)) raw.models.cloud ??= {};
    else delete raw.models.cloud; // no key: don't pretend Claude is available
  } else if (cloud && providerId(cloud.provider) && !backendReady(cloud, env)) {
    delete raw.models.cloud; // no key for the chosen provider: the cloud is off until there is one
  }
  // Kip Check on its own provider needs its own key; without it every check would quietly ask a person.
  const checker = raw.models.cloud?.checker as BackendConfig | undefined;
  if (checker?.provider && providerId(checker.provider) !== providerId(raw.models.cloud?.provider) && !backendReady(checker, env)) {
    throw new ModelConfigError(`models.cloud.checker uses ${checker.provider}, but ${keyEnvName(checker) ?? "its API key"} isn't set in .env. Add it, or remove "checker" to check with the main model's provider.`);
  }
  if (env.KIP_LOCAL_MODEL_URL) raw.models.local = { model: env.KIP_LOCAL_MODEL ?? "local", baseURL: env.KIP_LOCAL_MODEL_URL, ...(env.KIP_LOCAL_PROVIDER ? { provider: env.KIP_LOCAL_PROVIDER } : {}), ...(raw.models.local ?? {}) };
  return raw as KipConfig;
}

export async function createKip(config: KipConfig, opts: { jobs?: Job[]; extraTools?: Tool[]; sandbox?: SandboxRunner; mailer?: Mailer; dbPath?: string; share?: ShareConfig | null; fetch?: typeof fetch;
  /** Used instead of the reviewer policy.reviewer describes, when policy.reviewer is on (a plugin's private model, say). */
  reviewer?: Reviewer; fast?: FastChecker;
  /** Watch the documents folder for changes (on by default). Off, changes are still picked up on each tick. */
  watchDocuments?: boolean;
  /** Encrypts saved API keys (default KIP_SECRET). */
  secret?: string } = {}): Promise<Kip> {
  const dataDir = resolve(config.dataDir ?? "./data");
  const db = openDb(opts.dbPath ?? resolve(dataDir, "kip.db"));
  const audit = new Audit(db, opts.secret ?? process.env.KIP_SECRET ?? undefined);
  const rules = new DataRules(config.dataRules ?? DEFAULT_RULES);
  // The AI model page's choice, when one was saved, replaces the config file's.
  // A hosted Kip's models are managed outside it (KIP_MODELS_MANAGED=1).
  const managed = process.env.KIP_MODELS_MANAGED === "1";
  const keys = new KeyStore(db, opts.secret ?? process.env.KIP_SECRET ?? undefined);
  const fileModels = config.models ?? {};
  const keyOf = (fresh: Record<string, string> = {}) => (c: ModelChoice) => fresh[keyName(c)] ?? keys.get(keyName(c));
  let models = new Models(fileModels);
  let savedProblem: string | null = null;
  const savedAtStart = managed ? null : loadSaved(db);
  if (savedAtStart) {
    try {
      // Before keys were tied to an address, a hosted provider's key was kept under the provider's
      // name whatever address was saved. Keep such a setup working: copy that key to the address's own name.
      if (keys.ready) for (const c of [savedAtStart.worker, savedAtStart.checker]) {
        if (!c?.baseURL) continue;
        const id = providerId(c.provider);
        if (!id || id === "openai-compatible" || keyName(c) === id || keys.has(keyName(c))) continue;
        const old = keys.get(id);
        if (old) keys.set(keyName(c), old);
      }
      const missing = [savedAtStart.worker, savedAtStart.checker].filter((c): c is ModelChoice => !!c && PICKER_PROVIDERS.find((p) => p.id === providerId(c.provider))?.needsKey === true && !keys.get(keyName(c)));
      if (missing.length) throw new Error(keys.ready ? "A saved API key can't be read. KIP_SECRET in .env may have changed. Enter the key again on the AI model page." : "KIP_SECRET isn't set in .env, so saved API keys can't be read. Run kip setup, then enter the key again on the AI model page.");
      models = new Models(toModelConfig(savedAtStart, keyOf(), fileModels));
    } catch (err) {
      savedProblem = (err as Error).message;
    }
  }
  const contacts = () => {
    const rows = all<{ email: string | null; phone: string | null }>(db, "select email, phone from contacts where verified = 1");
    return { emails: rows.flatMap((r) => (r.email ? [r.email] : [])), phones: rows.flatMap((r) => (r.phone ? [r.phone] : [])) };
  };
  // The fast check's default can come from the environment (KIP_FAST_POLICY); policy.fast wins.
  const envFast = config.policy?.fast === undefined ? fastPolicyFromEnv(process.env) : null;
  const checker = new Checker(models, rules, { ...DEFAULT_POLICY, ...(config.policy ?? {}), ...(envFast ? { fast: envFast } : {}) }, contacts);
  const sandbox = opts.sandbox ?? sandboxFromEnv();

  const integrations: LoadedIntegration[] = [];
  for (const ic of config.integrations ?? []) {
    try {
      integrations.push(await loadIntegration(ic));
      audit.log("integration.connected", { name: ic.name }, { actor: "system" });
    } catch (err) {
      audit.log("integration.failed", { name: ic.name, error: (err as Error).message.slice(0, 300) }, { actor: "system" });
    }
  }
  const canRunCode = !!opts.sandbox || !!process.env.QR_API_KEY || process.env.KIP_ALLOW_UNSAFE_LOCAL_EXEC === "1";
  const tools = [...builtinTools({ mailer: opts.mailer, canRunCode }), ...(opts.extraTools ?? []), ...integrations.flatMap((i) => i.tools)];
  const jobs = [askKip, ...(opts.jobs ?? [])];
  // A rule whose own examples come out wrong stops Kip here, before it decides anything.
  checker.checkExamples(tools);
  checker.payments = new PaymentHistory(db);
  const missingMoney = checker.checkMoneyTools(tools);
  if (missingMoney.length) audit.log("money.missing", { tools: missingMoney, note: "listed in policy.money.tools but not available; payments through them ask a person" }, { actor: "system" });
  if (checker.moneySettings.on) {
    const m = checker.moneySettings;
    audit.log("money.on", { currency: m.currency, perPayment: m.perPayment, perDay: m.perDay, perMonth: m.perMonth, tools: Object.keys(m.tools), knownPayees: m.knownPayees.length, modelCheck: m.modelCheck, backgroundMayPay: m.backgroundMayPay }, { actor: "system" });
  }
  checker.reviewer = checker.reviewerSettings.on ? (opts.reviewer ?? reviewerFrom(checker.reviewerSettings, models, process.env, opts.fetch)) : null;
  checker.fast = checker.fastSettings.on ? (opts.fast ?? fastFrom(checker.fastSettings, process.env, opts.fetch)) : null;
  if (checker.fast) audit.log("fast.on", { fast: checker.fast.name, where: checker.fast.where, shadow: checker.fastSettings.shadow, allowAt: checker.fastSettings.allowAt, askAt: checker.fastSettings.askAt, unsure: checker.fastSettings.unsure }, { actor: "system" });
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

  const modelSettings: ModelSettings = {
    managed,
    canSaveKeys: keys.ready,
    get problem() { return savedProblem; },
    saved: () => (managed ? null : loadSaved(db)),
    keyHint: (c) => keys.hint(keyName(c as ModelChoice)),
    keyFor: (c) => keys.get(keyName(c as ModelChoice)),
    apply(choice, newKeys, by) {
      if (managed) return { ok: false, message: "This Kip's AI is managed by your Quiet Robot account." };
      if (Object.keys(newKeys).length && !keys.ready) return { ok: false, message: "Kip needs KIP_SECRET in .env to save keys safely. Run kip setup, which makes one, then restart Kip." };
      const roles = [choice.worker, choice.checker].filter((c): c is ModelChoice => !!c);
      for (const c of roles) {
        const p = PICKER_PROVIDERS.find((x) => x.id === providerId(c.provider));
        if (p?.needsKey && !newKeys[keyName(c)] && !keys.get(keyName(c))) return { ok: false, message: `Enter an API key for ${p.label}.` };
      }
      if (choice.checker && isLocalProvider(choice.worker.provider, choice.worker.baseURL) && !isLocalProvider(choice.checker.provider, choice.checker.baseURL)) {
        return { ok: false, message: "When the main model runs on this computer, Kip Check's must too, so nothing leaves it. Pick a model on this computer for Kip Check, or \"the same as the main model\"." };
      }
      try {
        models.reconfigure(toModelConfig(choice, keyOf(newKeys), fileModels));
      } catch (err) {
        return { ok: false, message: (err as Error).message };
      }
      for (const [name, value] of Object.entries(newKeys)) keys.set(name, value);
      const saved: SavedModels = { worker: choice.worker, ...(choice.checker ? { checker: choice.checker } : {}), savedBy: by, savedAt: now() };
      storeSaved(db, saved);
      savedProblem = null;
      audit.log("models.changed", {
        worker: `${choice.worker.provider}:${choice.worker.model}`,
        workerAddress: addressOf(choice.worker) || "provider's own",
        checker: choice.checker ? `${choice.checker.provider}:${choice.checker.model}` : "same",
        ...(choice.checker ? { checkerAddress: addressOf(choice.checker) || "provider's own" } : {}),
        newKeys: Object.keys(newKeys).map((n) => ({ for: n, fingerprint: keyFingerprint(newKeys[n]) })),
      }, { actor: `person:${by}` });
      return { ok: true, message: "Saved. Kip uses this from its next step." };
    },
    reset(by) {
      if (managed) return { ok: false, message: "This Kip's AI is managed by your Quiet Robot account." };
      try { models.reconfigure(fileModels); } catch (err) { return { ok: false, message: (err as Error).message }; }
      run(db, "delete from settings where key = 'models'");
      savedProblem = null;
      audit.log("models.changed", { worker: "from kip.config.json" }, { actor: `person:${by}` });
      return { ok: true, message: "Kip is back to the models in kip.config.json." };
    },
  };

  engine.resumeAll();
  return {
    config, db, audit, engine, checker, decider: new Decider(models, rules, checker.policy.threshold), share, sendsEmail: Boolean(opts.mailer), rules, models, integrations, tick, setToolMode, modelSettings,
    async close() {
      clearTimeout(debounce);
      watcher?.close();
      await indexing?.catch(() => undefined);
      for (const i of integrations) await i.close().catch(() => undefined);
      db.close();
    },
  };
}
