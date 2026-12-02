# @quietrobot/kip-core

## Overview
The core package of Kip: the helper loop, the action checker, data rules, approvals, the audit log, the
Sandboxes runner and the owner web app [package.json:description]. Its only entry point is `./src/index.ts`
[package.json:exports]. Runtime dependencies: `@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`, `@quietrobot/kip-integrations`, `hono`, `@hono/node-server`, `mammoth`, `unpdf`, `zod` [package.json:dependencies]. Tests live in `./test/` and run under the root `npm test`.

## Subdirectories & Boundaries
- src: [`./src/EGM.md`](./src/EGM.md) - the library: `createKip`, `Engine`, `Checker`, models, money rules, integrations, sharing; children `tools`, `web`, `vendor`
- eval: [`./eval/EGM.md`](./eval/EGM.md) - `npm run eval:decide`, a paid 130-case test of the checker's allow-or-ask decisions against live models
