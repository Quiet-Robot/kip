# @quietrobot/kip-integrations

## Overview

The integration kit for Kip. A business's custom integration is a small MCP server: declare each action, say whether it only reads, write its handler, and the kit registers it so Kip can list it, show it on approval cards and run each call through Kip Check. The package also exports Kip's strict Markdown renderer. Exports (`package.json`): `.` is `src/index.ts`, `./markdown` is `src/markdown.ts`. Dependencies: `@modelcontextprotocol/sdk` and `zod`. Human-facing usage lives in [README.md](./README.md).

## Subdirectories & Boundaries

- src: [./src/EGM.md](./src/EGM.md) - `defineIntegration`, `action`, `Risk` and `KIP_META` for building an MCP server; `renderMarkdown`, `markdownToEmailHtml`, `markdownToText` and `safeUrl` for escaped, link-checked, image-blocking output
- examples: [./examples/EGM.md](./examples/EGM.md) - runnable example integrations built on `src`

## Verification

- Run: `npm test` from the repository root
