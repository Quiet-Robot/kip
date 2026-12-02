# Kip Blueprint

## System Overview

Kip by Quiet Robot is a private AI helper for small businesses. It runs on the owner's computer, looks things up in their documents and contacts, does the math, drafts emails and updates records, and stops to ask a person before anything important happens (see [README.md](./README.md)). The code is a Node.js (>= 22.13) TypeScript npm workspace run through `tsx` with no build step (`apps/*`, `packages/*`).

- `apps/kip` holds the launchers: `main.ts` (the server), `demo.ts` (a sample business with a scripted or live model) and `setup.ts` (the wizard that writes `.env` and `kip.config.json`).
- `packages/core` is the library. `createKip` wires the SQLite store, audit log, data rules, models, checker, engine and integrations into one `Kip` object, and `createServer` serves it as a Hono web app and JSON API.
- `packages/plugins` and custom integrations are separate MCP servers. Core starts each plugin, and each custom integration with a `command`, as a child process and talks to it over stdio. An integration with a `url` is reached over HTTP instead. Both are built with `packages/integrations`.
- `install.sh` / `install.ps1` install a checked copy of Node.js plus Kip into a user folder and write the `kip` launcher. `Dockerfile` builds a container image.

```mermaid
flowchart LR
  owner[Owner / staff browser] -->|HTTP, session cookie| web[core/web createServer]
  hooks[Webhooks, API clients] -->|token / Bearer| web
  gateway[Sign-in gateway] -->|signed headers| web
  launch[apps/kip main.ts] --> app[core createKip]
  web --> app
  app --> engine[Engine run loop]
  engine -->|every tool call| checker[Checker: code rules, then models]
  engine --> db[(SQLite kip.db: runs, approvals, audit, outbox, docs ...)]
  checker --> models[Model APIs: Anthropic, OpenAI-compatible, local]
  engine -->|worker model turns| models
  checker -.->|optional| second[Fast-check service, HTTP reviewer]
  app -.->|optional| share[Decision sharing URL]
  engine -->|MCP stdio| plugins[plugins: calendar, documents, email, invoices, spreadsheets]
  engine -->|MCP stdio or HTTP| custom[custom integrations via kip-integrations]
  engine -->|run_code| sandbox[Quiet Robot Sandboxes API / LocalDevRunner]
  plugins --> ext[IMAP, SMTP, CalDAV, ICS, owner folders]
```

## Local Interface & Invariants

The root's own source files are the two installers. `Dockerfile`, `.env.example` and `kip.config.example.json` are config.

Interface:
- `install.sh` (POSIX sh; `curl ... | sh`) and `install.ps1` (PowerShell; `irm ... | iex`) take no arguments. Both read env vars only [install.sh:KIP_VERSION] [install.ps1:$KipVersion]:
  - `KIP_VERSION` (default `main`; `v*` selects a tag, anything else a branch).
  - `KIP_DIR` (default `~/.kip` or `%LOCALAPPDATA%\Kip`).
  - `KIP_HOME` (default `~/Kip` or `%USERPROFILE%\Kip`).
  - `KIP_SOURCE` (a local or http(s) archive in place of GitHub).
  - `KIP_NO_START`: skips the closing "Start the demo now? [Y/n]" prompt. Without it, the installer runs `kip demo` unless the answer starts with `n`; `install.sh` asks only on a terminal.
- The generated launcher (`bin/kip`, or `bin\kip.cmd` on Windows) takes `start` (the default), `setup`, `demo`, `update` and `folder`. Anything else prints usage and exits 1. It sets `KIP_LAUNCHER=1` and defaults `KIP_OPEN_BROWSER=1` [install.sh:$KIP_DIR/bin/kip heredoc] [install.ps1:kip.cmd here-string]
- `Dockerfile`: `node:22-slim`, runs `apps/kip/src/main.ts` with `HOST=0.0.0.0`, `PORT=8484`, `KIP_CONFIG=/config/kip.config.json`, `VOLUME /app/data`, as user `node` [Dockerfile:FROM/CMD] [Dockerfile:ENV]
- Root scripts: `setup`, `start`, `demo` and `dev` run `apps/kip/src/{setup,main,demo}.ts`; `test`; `typecheck`; `eval:decide` [package.json:scripts]

Invariants:
- `install.sh` exits 1 when `curl`, `tar` or `uname` is missing, or when both `shasum` and `sha256sum` are [install.sh:need] [install.sh:sha]
- Only macOS and Linux on arm64 or x64 (`install.sh`), and Windows on ARM64 or AMD64 (`install.ps1`), are accepted. Anything else exits 1 [install.sh:case uname -s] [install.sh:case uname -m] [install.ps1:$arch]
- The Node.js 24 download must match its SHA-256 in `SHASUMS256.txt`, or the install stops [install.sh:Node.js block] [install.ps1:Node.js block]
- On macOS and Linux the existing app folder is replaced only after `npm ci --omit=dev` succeeds. On Windows the new copy moves into place first, and a failed `npm ci` restores `app-old` [install.sh:npm ci] [install.ps1:npm ci rollback]
- The `PATH` line (shell rc files) or the User `Path` entry is added only when it is not already there [install.sh:rc loop] [install.ps1:user Path]
- `kip start` runs setup first when `kip.config.json` is missing in `KIP_HOME`, and exits 1 if setup fails [install.sh:kip launcher start] [install.ps1:kip.cmd start]

Side effects: the installers download Node.js from nodejs.org and Kip from codeload.github.com, and install npm packages. They write `KIP_DIR/{node,app,bin}` and create `KIP_HOME`. They append a `PATH` line to `~/.profile`, to `~/.zshrc` on macOS or when it exists, and to `~/.bashrc` when it exists. On Windows they change the User `Path` and two Start menu shortcuts. `kip update` re-downloads the installer from `raw.githubusercontent.com` and runs it [install.sh:Node.js block] [install.sh:rc loop] [install.ps1:SetEnvironmentVariable] [install.ps1:WScript.Shell] [install.sh:kip launcher update].

## Subdirectories & System Boundaries

- apps: [`./apps/EGM.md`](./apps/EGM.md) - runnable applications. Today that is only `@quietrobot/kip` ([`./apps/kip/EGM.md`](./apps/kip/EGM.md)): the server, demo and setup launchers. All logic comes from `kip-core`.
- packages: [`./packages/EGM.md`](./packages/EGM.md) - libraries:
  - [`core`](./packages/core/EGM.md): engine, checker, store, models, web app.
  - [`integrations`](./packages/integrations/EGM.md): the MCP integration kit and the Markdown renderer.
  - [`plugins`](./packages/plugins/EGM.md): the five bundled MCP servers.

Not code: `docs/` (user and developer guides, screenshots), `.github/` (CI workflows, issue templates), `eval-out/` (saved evaluation results).

## Global Invariants

- Permission comes only from the owner's own words, `runs.owner_text`. Webhook bodies, email text, documents and tool results are outside content: they are wrapped as untrusted and never grant anything [packages/core/src/engine.ts:Engine.start] [packages/plugins/src/email.ts:UNTRUSTED]
- Every call to a known tool, whether built-in, from a plugin or from a custom integration, goes through `Checker.check` before it runs. Code rules decide first. The fast check and the decision models can only allow or ask; the optional reviewer (off by default) can also block a high-risk action. Only money rules can approve a payment [packages/core/src/engine.ts:Engine.step] [packages/core/src/checker.ts:Checker.check] [packages/core/src/reviewer.ts:settle] [packages/core/src/money.ts:decideMoney]
- Approvals are single use and tied to the hash of the exact arguments shown to the person [packages/core/src/engine.ts:Engine.decide]
- An integration's declared risk is trusted only for bundled plugins (`use`) or entries with `trustDeclaredRisk: true`. Every other tool counts as `outside` unless the config sets its risk. `KIP_META` must stay the same string in `packages/integrations/src/index.ts` and `packages/core/src/integrations.ts` [packages/core/src/integrations.ts:loadIntegration]
- Stdio integrations get only `PATH` plus their configured env, not Kip's environment [packages/core/src/integrations.ts:loadIntegration]
- Plugins that work in folders resolve every model-given path inside their configured folder, and the documents and spreadsheets plugins write new files or back a file up instead of overwriting the owner's. Invoices rewrites only its own `invoices.json` ledger, through a temp file and rename [packages/plugins/src/lib/files.ts:safePath] [packages/plugins/src/lib/files.ts:backup]
- The audit log is an append-only SHA-256 hash chain [packages/core/src/audit.ts:Audit.log]
- Data rules run before cloud model calls: `block` refuses the run, `keep_local` forces the local model, and sensitive values are redacted on cloud routes [packages/core/src/engine.ts:Engine.start] [packages/core/src/datarules.ts:DEFAULT_RULES]
- The server refuses to start without a config file or a `KIP_PASSWORD` of at least 8 characters. It also stops on config, model or logic-example errors from `loadConfig` and `createKip`, and on a `KIP_GATEWAY_SECRET` under 32 characters [apps/kip/src/main.ts] [packages/core/src/app.ts:loadConfig] [packages/core/src/web/server.ts:createServer]

## Global Side Effects

- One SQLite database per install, at `<dataDir>/kip.db` (default `./data`, WAL mode) [packages/core/src/db.ts:openDb]
- Network: model providers, an optional fast-check service, an HTTP reviewer and decision sharing, Quiet Robot Sandboxes, MCP servers over HTTP. The plugins also reach IMAP, SMTP, CalDAV and ICS feeds [packages/core/src/EGM.md] [packages/plugins/src/EGM.md]
- Child processes: MCP stdio integrations and bundled plugins, and `python3`/`bash` for `LocalDevRunner` when `KIP_ALLOW_UNSAFE_LOCAL_EXEC=1` [packages/core/src/integrations.ts:bundledPluginCommand] [packages/core/src/sandbox.ts:LocalDevRunner.run]
- Files: `.env` and `kip.config.json` in the working directory, the documents folder (watched and indexed), and the plugin folders for documents, spreadsheets, invoices and saved email attachments, with backups in `<folder>/.kip-backups` [apps/kip/src/setup.ts] [packages/plugins/src/lib/files.ts:backup] [packages/core/src/app.ts:createKip]
- Environment: the variables in `.env.example`, plus `KIP_MODEL_PROVIDER`, `KIP_MODEL`, `KIP_MODEL_BASE_URL`, `KIP_MODEL_API_KEY`, `KIP_CHECKER_MODEL`, `KIP_LOCAL_PROVIDER`, `KIP_MODELS_MANAGED`, `KIP_FAST_POLICY`, `KIP_FAST_TOKEN`, `KIP_REVIEWER_TOKEN`, `KIP_HTTPS` and `KIP_GATEWAY_SECRET`. Each is listed with its reader in [core/src](./packages/core/src/EGM.md), [core/src/web](./packages/core/src/web/EGM.md) and [apps/kip/src](./apps/kip/src/EGM.md). Each plugin reads its own folder, email and calendar variables ([plugins/src](./packages/plugins/src/EGM.md))
- HTTP listener on `HOST:PORT` (default `127.0.0.1:8484`) and a 60-second `tick` that runs schedules, re-indexes documents and flushes shared decisions [apps/kip/src/main.ts:serve] [apps/kip/src/main.ts:timer]

## System Verification

- Run: `npm test` (all `packages/*/test/*.test.ts` and `apps/*/test/*.test.ts`)
- Run: `npm run typecheck`
- Optional, paid: `npm run eval:decide` (needs `ANTHROPIC_API_KEY`)
