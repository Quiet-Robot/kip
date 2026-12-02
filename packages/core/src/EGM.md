# Kip Core

## Overview
The library behind `@quietrobot/kip-core`: the helper loop (`Engine`), the action checker that decides whether
each tool call runs, asks a person or is blocked (`Checker`), data rules, approvals, the hash-chained audit log,
model routing across Anthropic and OpenAI-compatible providers, MCP integrations, money rules, the code
sandbox runner, decision sharing and Kip Decide. `createKip` wires it all into one `Kip` object that the web
app (`./web/`) serves. Storage is one SQLite file per install.

## Interface
The package exports only what `index.ts` re-exports [index.ts]. Child contracts:
- [`./tools/EGM.md`](./tools/EGM.md): built-in tools, `Tool`, `Risk`, `ToolContext`, document indexing
- [`./web/EGM.md`](./web/EGM.md): `createServer`, routes, sign-in and gateway auth
- [`./vendor/EGM.md`](./vendor/EGM.md): vendored Quiet Robot Sandboxes HTTP client (internal)

Assembly and storage:
- `createKip(config, opts?) => Promise<Kip>`; `Kip { config, db, audit, engine, checker, decider, share, rules, models, integrations, modelSettings, setToolMode, tick, close }` [app.ts:createKip] [app.ts:Kip]
- `loadConfig(path) => KipConfig`: JSON config plus model settings from env. It throws when the file is missing, drops `models.cloud` when its provider has no key, and throws `ModelConfigError` when `models.cloud.checker` names another provider without that provider's key [app.ts:loadConfig]
- `openDb(path)`, `all`, `one`, `run`, `now`, `newId`, `type Db` [db.ts:openDb]
- `Audit`: `log(action, detail, {runId?, actor?})`, `list({runId?, limit?, before?})`, `verify()` [audit.ts:Audit]

Run loop and decisions:
- `Engine`: `start`, `advance`, `decide(approvalId, approve, by, note?, changes?)`, `sendDraft`, `reply`, `stop`, `resumeAll`, `live` events `run:<id>`; `RunRow`, `RunStatus` [engine.ts:Engine]
- `Checker(models, rules, policy?, contacts?)`: `check(input) => Promise<Verdict>`, `decideByCode`, `fixedRules`, `grounding`, `applyToolModes`, `modeOf`, `checkExamples`, `checkMoneyTools`, `recordPayment` [checker.ts:Checker]
- `DEFAULT_POLICY`, `validatePolicy`, `PolicyError`, `TOOL_MODES` (`decide | ask | off`), `quoteIsGenuine`, `recipientsOf`, `ungrounded`; types `Policy`, `Verdict` (decision `allow | ask | block`; layer `rules | logic | grounding | money | checker | reviewer`), `CheckInput`, `ContactBook` [checker.ts:Verdict]
- `Decider(models, rules, threshold = 0.8)`: `ask`, `askMany`; `validateQuestion`, `DecideError`, `DECIDE_LIMITS` [decide.ts:Decider]
- Logic rules: `and`, `or`, `not`, `evaluate`, `guard`, `allows`, `checkExamples`, `leanOf`, `describeLogic`, `describeRule`, `validateRules`, `toNumber`, `RuleError`; types `Truth`, `Expr`, `LogicRule`, `Facts` [logic.ts:evaluate]
- Shell parsing: `splitShell`, `commandsOf`, `startsWithPattern` [commands.ts:splitShell]
- Owner-text checks: `recordMismatch`, `readMismatch`, `ownerFiles`, `nearMissNames`, `lookalikeFiles`, `wipedFields`, `editDistance` [records.ts:recordMismatch]; `detailMismatch`, `ownerTimes`, `ownerDates`, `ownerAmounts` [details.ts:detailMismatch]; `calcMismatch`, `ownerNumbers` [calc.ts:calcMismatch]
- Data rules: `DataRules` (`scan`, `strictest`, `redact`, `restore`), `DEFAULT_RULES` (`ssn`, `card`, `bank` redact; `password` block; `health` keep_local) [datarules.ts:DEFAULT_RULES]
- Calibration: `calibrate`, `pCovered` [calibration.ts:calibrate]

Models and second opinions:
- `Models(config, env)`: `turn(route, req)`, `has`, `name`, `provider`, `reconfigure`; `DEFAULT_CLOUD_MODEL` and `DEFAULT_DECIDER_MODEL` = `"claude-haiku-5-5"`; `plainError` [models.ts:Models]
- Providers: `PRESETS` (openai, xai, groq, openrouter, together, deepseek, mistral, gemini, ollama, vllm, llamacpp, lmstudio), `PROVIDER_NAMES`, `providerId`, `backendReady`, `keyEnvName`, `ChatClient`, `ProviderError`, `ModelConfigError` [providers.ts:PRESETS]
- Fast check: `NoulChecker`, `fastFrom`, `fastSettings`, `fastPolicyFromEnv`, `fastActionText`, `DEFAULT_FAST`, `FAST_QUESTION`, `FastError` [fast.ts:fastSettings]
- Reviewer: `ModelReviewer` (alias `ClaudeReviewer`), `HttpReviewer`, `reviewerFrom`, `reviewerSettings`, `settle`, `parseReview`, `reviewPrompt`, `DEFAULT_REVIEWER`, `REVIEWER_SYSTEM`, `ReviewerError` [reviewer.ts:settle]
- Router: `routerSettings`, `MonthlyCount`, `DEFAULT_ROUTER`, `DEFAULT_ESCALATE_MODEL` = `"claude-sonnet-5-5"`, `RouterError` [router.ts:routerSettings]
- Money: `decideMoney`, `moneySettings`, `paymentOf`, `payeeKey`, `periodStarts`, `PaymentHistory`, `DEFAULT_MONEY`, `MoneyError` [money.ts:decideMoney]

Outside connections:
- `loadIntegration(cfg) => { name, tools, close }`: MCP server tools wrapped as Kip tools [integrations.ts:loadIntegration]
- `askKip` (job id `ask`), `toolAllowed(job, name)`, types `Job`, `JobInput` [jobs.ts:askKip]
- `SandboxRunner`, `QuietRobotSandboxes`, `LocalDevRunner`, `sandboxFromEnv` [sandbox.ts:sandboxFromEnv]
- `DecisionShare`, `Scrubber`, `shareFromEnv` [sharing.ts:DecisionShare]
- Exported types: `KipConfig`, `ToolMode`, `DataRule`, `ModelConfig`, `RouteConfig`, `Route`, `Role`, `BackendConfig`, `Preset`, `IntegrationConfig`, `Lean`, `RuleExample`, `CommandPattern`, `Commands`, `Reviewer`, `Review`, `ReviewRequest`, `ReviewerSettings`, `RiskLevel`, `Authorization`, `ReviewOutcome`, `Question`, `Answer`, `Calibration`, `CalibrationPoint`, `DecisionRecord`, `ShareConfig`, `ShareOutcome`, `FastChecker`, `FastSettings`, `FastAnswer`, `FastRequest`, `RouterSettings`, `MoneySettings`, `MoneyTool`, `MoneyAnswer`, `Payment`, `PaymentRecord`, `Bill` [index.ts]
- Internal, not re-exported: `modelsettings.ts` (`KeyStore`, `loadSaved`, `storeSaved`, `toModelConfig`, `listModels`, `testModel`) [modelsettings.ts:KeyStore]

## Invariants
Permission and decisions:
- Only `runs.owner_text` can grant permission; webhook and other outside content goes in `<untrusted_data>` after `defang` and never joins it [engine.ts:Engine.start] [engine.ts:defang]
- Every call to a known tool goes through `Checker.check` (unknown tools, and the last call of a turn cut off at `max_tokens`, are refused unchecked): `allow` runs, `block` returns "Not allowed", `ask` inserts a `pending` approval with `args_hash = sha256(JSON(realArgs))` [engine.ts:Engine.step]
- Code decides first, in this order: blocked tools and data that may not leave, logic block rules, fixed asks, logic ask rules, read and calculation mismatches (skipped for `autoAllow` tools), fixed allows (`read`, `draft`, `compute`, `autoAllow`), recipient grounding and record/detail checks, then money rules for money tools or logic allow rules for every other tool, never both [checker.ts:Checker.decideByCode]
- Then models, in order:
  - The fast check, off by default [fast.ts:DEFAULT_FAST]. It cannot allow when `ownerRules` exist. A server `detail_check: "held"` forces an ask, `unsure: "person"` asks a person directly, and a failure pauses it for `fastPauseMs` (default 60 s) [checker.ts:Checker.check] [router.ts:DEFAULT_ROUTER].
  - The checker ladder, which stops on allow or a sure answer. When unsure it escalates once to `escalateModel`, or to `DEFAULT_ESCALATE_MODEL` when Kip Check's provider is Anthropic, at most `escalateMonthly` times a month (default 2000) [checker.ts:Checker.askModel] [router.ts:DEFAULT_ROUTER].
  - The reviewer, on a non-money ask.
- The fast check and the ladder never return `block`. No answer, a failed quote check or confidence below `policy.threshold` (default 0.8, valid 0.5 to 1) means ask [checker.ts:Checker.askModel] [checker.ts:validatePolicy]
- When money rules allow a payment and `policy.money.modelCheck` is on (the default), the ladder looks once more and can only turn it into an ask [checker.ts:Checker.check] [money.ts:DEFAULT_MONEY]
- The decision model sees placeholder args, never `realArgs` [checker.ts:Checker.askModel]
- For `outside` and `money` tools, and a `savesRecipient` tool given an `id`, every email and phone must be named by the owner or belong to a verified contact, and every URL host must be named by the owner. Otherwise Kip asks [checker.ts:ungrounded] [checker.ts:Checker.decideByCode]
- Only money rules can approve a payment: owner allow rules and the reviewer never can; payee must be person-approved before or listed, bank details must match the last person-approved fingerprint, amounts must have a source and stay within per-payment, per-day and per-month caps, and repeats within `duplicateDays` ask. Money is off by default [checker.ts:Checker.decideByCode] [money.ts:decideMoney] [money.ts:DEFAULT_MONEY]
- The reviewer is off by default [reviewer.ts:DEFAULT_REVIEWER] [reviewer.ts:settle] [reviewer.ts:parseReview] [checker.ts:Checker.review]:
  - It approves only a kind listed in `mayApprove`. That is `change` by default; `outside` must be configured, and money never.
  - An approval also needs low risk, `medium` or `high` authorization, a genuine owner quote and confidence at or above its threshold (default 0.9).
  - With `mayDeny` (default true) it blocks a `high` or `critical` risk action it is sure about. This is the one model path that can return `block`.
  - A cloud reviewer is skipped on local runs that may not use the cloud.
  - Malformed reviews become `hold`.
- An approval is single use: `pending` to `approved` or `denied`, `used` right before it runs, `expired` when the run stops or no longer waits; the stored args must still hash to `args_hash` [engine.ts:Engine.decide]
- An approval whose fields the person edited must still pass the fixed rules and the owner's logic refuse rules [engine.ts:Engine.decide]
- A run fails after `maxSteps` (default 30) steps [engine.ts:Engine.step]
- `reply` works only on a `done` run. It refuses `block` data, and `keep_local` data on cloud runs. It switches the run to mode `owner`, so the reply counts as the owner's words even on a background run [engine.ts:Engine.reply]

Data and configuration:
- A `block` data finding refuses the run; `keep_local` forces the local route; on cloud routes text and tool results are redacted to `[<RULE>_n]` tokens (for example `[SSN_1]`), whose map stays in `runs.redactions`. On a cloud run, a tool result holding `block` or `keep_local` data is replaced with a `[Withheld: …]` note and audited as `data.withheld` [engine.ts:Engine.start] [engine.ts:Engine.screenResult] [datarules.ts:DataRules.redact]
- On the local route, `makeBackend` refuses hosted presets and `openai-compatible` without a `baseURL` [models.ts:makeBackend]
- The audit log is a SHA-256 hash chain from a 64-zero genesis; `Audit` has no update or delete; `verify()` names the first broken row [audit.ts:Audit.log] [audit.ts:Audit.verify]
- Policy, logic rules and their examples, money tools, fast, reviewer and router settings are validated at startup and throw on bad input [checker.ts:Checker.constructor] [app.ts:createKip] [logic.ts:validateRules]
- `run_code` is available only with an injected sandbox, `QR_API_KEY`, or `KIP_ALLOW_UNSAFE_LOCAL_EXEC=1`; `LocalDevRunner` refuses otherwise [app.ts:createKip] [sandbox.ts:LocalDevRunner.run]
- Remote sandboxes run with egress denied and are always destroyed [sandbox.ts:QuietRobotSandboxes.run]
- Integration tools get risk `outside` unless configured, or declared by a bundled or `trustDeclaredRisk` integration, which also maps the MCP `readOnlyHint` to `read`; stdio integrations see only `PATH` plus their configured env [integrations.ts:loadIntegration]
- Model API keys saved from the web are AES-256-GCM encrypted with a key derived from `KIP_SECRET`; without it they cannot be saved [modelsettings.ts:KeyStore]
- Decision sharing follows `opts.share` when it is given. Otherwise it is on only when both `KIP_SHARE_URL` and `KIP_SHARE_TOKEN` are set, and `shareFromEnv` throws unless the URL is https (or http on localhost or 127.0.0.1). Records are scrubbed of data-rule matches, emails, phones, names and the business name before they are queued. Limits: at most 5000 queued, 32 KiB per record, uploads in batches of 50 with a 15 s timeout, and records nobody answered become `no_answer` after 14 days [app.ts:createKip] [sharing.ts:shareFromEnv] [sharing.ts:Scrubber.text] [sharing.ts:DecisionShare]
- `validateQuestion` enforces 2 to 20 distinct answers of up to 100 chars, a 2000-char question, a 20,000-byte context and 100-char ids. `askMany` allows at most 20 questions [decide.ts:DECIDE_LIMITS] [decide.ts:validateQuestion] [decide.ts:Decider.askMany]

## Side Effects
- SQLite file at `opts.dbPath` or `<dataDir>/kip.db` (default `./data`), WAL mode; tables from `db.ts` (`runs`, `approvals`, `audit`, `notes`, `contacts`, `outbox`, `schedules`, `tool_rules`, `payments`, `bills`, `docs`, `doc_files`) plus `secrets` and `settings` created by `modelsettings.ts` and `shared_decisions` by `sharing.ts` [db.ts:openDb] [modelsettings.ts:KeyStore] [modelsettings.ts:loadSaved] [sharing.ts:DecisionShare]
- Startup migrations: backfill `doc_files` from `docs`; add `contacts.verified` (default 1) [db.ts:openDb]
- Env vars: `KIP_MODEL_PROVIDER`, `KIP_MODEL`, `KIP_MODEL_BASE_URL`, `KIP_MODEL_API_KEY`, `KIP_CHECKER_MODEL`, `KIP_LOCAL_MODEL`, `KIP_LOCAL_MODEL_URL`, `KIP_LOCAL_PROVIDER`, `KIP_MODELS_MANAGED`, `KIP_SECRET`, `KIP_ALLOW_UNSAFE_LOCAL_EXEC`, `QR_API_KEY`, `QR_BASE_URL`, `KIP_FAST_POLICY`, `KIP_FAST_TOKEN`, `KIP_REVIEWER_TOKEN`, `KIP_SHARE_URL`, `KIP_SHARE_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, provider key vars, `PATH`, and `${NAME}` references in integration env [app.ts:loadConfig] [app.ts:createKip] [fast.ts:fastFrom] [reviewer.ts:reviewerFrom] [sharing.ts:shareFromEnv] [sandbox.ts:sandboxFromEnv] [providers.ts:keyFor] [integrations.ts:fromEnv]
- Network: Anthropic and OpenAI-compatible model APIs, the fast-check URL, the HTTP reviewer, MCP servers over HTTP, the share URL, Quiet Robot Sandboxes, and the model picker's model list and test call [models.ts:anthropicCloudTurn] [modelsettings.ts:listModels] [modelsettings.ts:testModel] [providers.ts:ChatClient.turn] [fast.ts:NoulChecker.score] [reviewer.ts:HttpReviewer.review] [integrations.ts:loadIntegration] [sharing.ts:DecisionShare.flush] [sandbox.ts:QuietRobotSandboxes.run]
- Child processes: MCP stdio integrations and bundled plugins; `python3` or `bash` in a temp dir for `LocalDevRunner` [integrations.ts:bundledPluginCommand] [sandbox.ts:LocalDevRunner.run]
- Files: reads the config file, the documents folder (watched recursively, 2 s debounce) and trusted price sheets [app.ts:loadConfig] [app.ts:createKip] [money.ts:sheetLines]
- `tick()` runs due `schedules`, re-indexes documents and flushes shared decisions; `resumeAll()` restarts `running` runs at startup [app.ts:createKip] [engine.ts:Engine.resumeAll]
- In-process state: active runs, monthly escalation count, the fast-check pause (`Checker.fastPausedUntil`), `live` event emitter [engine.ts:Engine] [router.ts:MonthlyCount] [checker.ts:Checker]

## Verification
- Run: `npm test` (repo root; core tests are `packages/core/test/*.test.ts`)
- Run: `npm run typecheck`
