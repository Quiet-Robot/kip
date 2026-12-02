# packages

## Overview

Library packages in the npm workspace (`packages/*` in the root `package.json` `workspaces`). `kip-core` is the server library that `apps/kip` runs. `kip-plugins` and custom integrations are separate MCP servers. Core starts plugins and `command` integrations as child processes and talks to them over stdio, and it reaches `url` integrations over HTTP. Both are built with `kip-integrations`.

## Subdirectories & Boundaries

- core: [`./core/EGM.md`](./core/EGM.md) - `@quietrobot/kip-core`: `createKip`, the `Engine` run loop, the `Checker` that allows, asks or blocks each tool call, data rules, money rules, the SQLite store, the hash-chained audit log, model providers, MCP integration loading, the code sandbox and the owner web app (`createServer`). It also holds the paid checker evaluation (`npm run eval:decide`).
- integrations: [`./integrations/EGM.md`](./integrations/EGM.md) - `@quietrobot/kip-integrations`: `defineIntegration` turns declared actions into an MCP server and carries each action's suggested `risk` and `label` under `_meta["quietrobot.com/kip"]`. It also exports the escaping Markdown renderer (`./markdown`). Includes a JSON-file ticket server as an example.
- plugins: [`./plugins/EGM.md`](./plugins/EGM.md) - `@quietrobot/kip-plugins`: five bundled stdio MCP servers (calendar, documents, email, invoices, spreadsheets). Core launches them through `bundledPluginCommand` when an integration entry sets `"use": "<name>"`. Model-given paths stay inside each plugin's folder (`safePath`), and the documents and spreadsheets plugins write new files or back a file up before changing it. Invoices rewrites its own `invoices.json` ledger in place.
