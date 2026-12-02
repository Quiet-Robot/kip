# kip launchers (`apps/kip/src`)

## Overview

Thin entry scripts for the `@quietrobot/kip` package. `main.ts` starts the real server, `demo.ts` starts a throwaway sample-business server, and `setup.ts` is the first-run wizard that writes `.env` and `kip.config.json`. `cli.ts` holds two shared helpers. All Kip logic (`createKip`, `createServer`, `loadConfig`, `PRESETS`, `providerId`, the `Job`/`Tool`/`Reviewer`/`KipConfig` types) comes from `@quietrobot/kip-core`. `serve` comes from `@hono/node-server`, which reaches this package through `packages/core/package.json` and is not declared in `apps/kip/package.json`.

## Interface

- `[cli.ts:cmd]` `cmd(name: "setup" | "start" | "demo"): string`. Returns `kip <name>` when `KIP_LAUNCHER` is set, else `npm start` for `start` and `npm run <name>` for the others.
- `[cli.ts:openBrowser]` `openBrowser(url: string): void`. A no-op unless `KIP_OPEN_BROWSER === "1"`.
- `[main.ts]` Entry for `npm start` (and `npm run dev` with `--watch`) and the package bin `kip`. It reads no `argv`.
  - Env read: `KIP_CONFIG` (default `./kip.config.json`), `KIP_PASSWORD`, `KIP_SECRET`, `KIP_TRUST_PROXY` (`"1"`), `KIP_API_TOKEN`, `KIP_GATEWAY_SECRET`, `PORT` (default `8484`) and `HOST` (default `127.0.0.1`).
  - `QR_API_KEY` and `KIP_ALLOW_UNSAFE_LOCAL_EXEC` only choose which startup messages it prints.
- `[main.ts:plugins]` Each entry in `config.plugins` is a module that may export `jobs: Job[]`, `tools: Tool[]` and `reviewer: Reviewer`. They are passed as `createKip(config, { jobs, extraTools: tools, reviewer })`.
- `[demo.ts]` Entry for `npm run demo`. It reads no `argv`.
  - Env read: `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`, `KIP_DEMO_SCRIPTED`, `KIP_DEMO_MODEL` (default `claude-haiku-5-5`), `PORT` (default `8484`) and `KIP_API_TOKEN`.
  - The business is "Maple Street Plumbing" and the sign-in password is hard-coded to `kip-demo`.
  - It passes `demo: "live" | "scripted"` to `createKip`. That turns on the web app's demo behaviour: the AI model page can't be changed, and there is no forced model setup.
- `[demo.ts:script]` A local scripted stand-in for the Anthropic Messages API.
  - A system prompt starting with "You are Kip Check" gets a `decide` tool_use answer.
  - A request with an email address that mentions a quote, price, cost or charge plays out `search_documents`, `calculate`, `draft_email` and `send_email` turns.
  - Greetings and "what can you do" get an intro. Anything else gets one `search_documents` turn and an answer from the best-matching document lines.
- `[setup.ts]` Entry for `npm run setup`. It reads no `argv`.
  - Prompts, in order: provider, API key and/or model, business name, office password, documents folder, free plugins (y/n).
  - Env fallbacks come from `process.env`, which setup does not load `.env` into. `ANTHROPIC_API_KEY` and the preset's `keyEnv` are used after the values in `.env`, and `KIP_BUSINESS` after the existing config's `business.name`.

## Invariants

- `[main.ts]` Startup order: Node version check, `.env` load, config existence check, `loadConfig`, password check, plugin imports, `createKip`, `serve`, `tick`.
- `[main.ts]` Exits 1 with a message in the three cases below. Uncaught errors from `loadConfig`, `createKip` and `createServer`, such as a `ModelConfigError` or a `KIP_GATEWAY_SECRET` under 32 characters, also stop it.
  - Node is older than 22.13.
  - The config file is missing. The message names `cmd("setup")`.
  - `KIP_PASSWORD` is missing or shorter than 8 characters.
- `[main.ts:plugins]` A plugin spec is imported as a file URL when `resolve(spec)` exists on disk, else as a bare specifier. Plugins load in config order, and if several export a `reviewer`, the last one wins.
- `[main.ts:shutdown]` On SIGINT or SIGTERM: clear the tick interval, await `kip.close()`, exit 0.
- `[demo.ts:live]` Live mode runs only when a key is present and `KIP_DEMO_SCRIPTED !== "1"`. Otherwise `models.cloud` points at the local fake server with model `kip-demo (scripted)`.
- `[demo.ts:script]` The scripted checker approves (`covered: true`) only when the first message contains "send it" and the conversation mentions `send_email`.
- `[demo.ts:script]` The scripted quote is visits x $185, plus $75 after hours, with a $300 minimum. Visits default to 1.
- `[demo.ts:stop]` On SIGINT or SIGTERM: await `kip.close()`, close the fake server, exit 0.
- `[setup.ts:ask]` When stdin is not a TTY, every prompt returns its current or default value, and `required()` does not loop. When interactive, `required()` repeats until the answer is non-empty.
- `[setup.ts:provider]` `local` maps to `ollama`. An unknown provider, or `openai-compatible`, falls back to `claude`.
- `[setup.ts:password]` A password under 8 characters is replaced with `randomBytes(9)` encoded as base64url.
- `[setup.ts:out]` What `.env` keeps and fills in:
  - Existing `.env` values are kept, except `KIP_PASSWORD` and the provider's key variable, which take the new answers.
  - Commented `# KEY=` lines are added for optional keys not yet set: `ANTHROPIC_API_KEY`, `XAI_API_KEY`, `OPENAI_API_KEY`, `KIP_LOCAL_MODEL_URL`, `KIP_LOCAL_MODEL`, `QR_API_KEY`, `QR_BASE_URL`, `KIP_API_TOKEN`.
  - `KIP_SECRET` is kept, or generated from `randomBytes(24)`.
  - `PORT` defaults to `8484` and `HOST` to `127.0.0.1`.
  - Values containing whitespace, `#`, `"` or `'` are written JSON-quoted.
- `[setup.ts:config]` `models` is rewritten only when the provider changed or no config existed. Otherwise only that route's model name is updated, and only when one was entered.
- `[setup.ts:config]` Local providers (ollama, vllm, llamacpp, lmstudio) replace `models` with a local-only entry.
- `[setup.ts:add]` The sheets, documents and invoices integrations are added only when no existing entry has the same `name` or `use`.

## Side Effects

- `[main.ts]` `[demo.ts]` Load `./.env` into `process.env` with `process.loadEnvFile` when the file exists.
- `[main.ts:loadConfig]` Reads the config file. `[main.ts:plugins]` dynamically imports the plugin modules.
- `[main.ts:serve]` Starts an HTTP listener on `HOST:PORT`.
- `[main.ts:timer]` Runs `kip.tick()` once at startup and then every 60 s. Errors from the interval go to stderr; errors from the first call are swallowed.
- `[main.ts]` Prints a status summary to stdout, which includes `select count(*) as n from docs` on `kip.db`. Prints warnings for unsafe local exec, a missing model and a missing `KIP_SECRET`.
- `[cli.ts:openBrowser]` Spawns a detached, unref'd `open` (darwin), `cmd /c start` (win32) or `xdg-open` (other). Spawn errors are swallowed.
- `[demo.ts:fake]` In scripted mode only, listens on `127.0.0.1` at a random port.
- `[demo.ts:serve]` Listens on `127.0.0.1:PORT`.
- `[demo.ts:dir]` `mkdtempSync(tmpdir()/kip-demo-)`, then writes four sample documents under `documents/`. Nothing deletes the directory afterwards.
- `[setup.ts]` Reads `./.env` (with `util.parseEnv`) and `./kip.config.json` from the cwd. It does not change `process.env`.
- `[setup.ts:lines]` Overwrites `./.env`, then chmods it to 0600. chmod errors are ignored.
- `[setup.ts:config]` Overwrites `./kip.config.json`.
- `[setup.ts]` Creates the documents folder when it is missing and writes `example-price-sheet.md` into it.
- `[setup.ts]` Prints a summary to stdout. When a password was generated, the summary shows it in plain text.

## Verification

- Run: `npm test` (from the repo root)
