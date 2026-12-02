# CRM example integration

## Overview

A runnable example of a custom integration: a tiny job-ticket system kept in a JSON file, served as an MCP server over stdio. It stands in for a client's own dispatch, CRM or accounting system. It imports the kit by relative path (`../../src/index.ts`), not the package name.

## Interface

- MCP server named `tickets`, served with `serveStdio()` [server.ts:defineIntegration]
- Tool `list_tickets` (`readOnly: true`): input `{ customer?: string, open_only?: boolean }`; returns the matching tickets as JSON [server.ts:list_tickets]
- Tool `create_ticket`: input `{ customer: string, summary: string }`; returns `Opened ticket #<id>.` [server.ts:create_ticket]
- `Ticket`: `{ id: number, customer: string, summary: string, status: "open" | "done", created: string }` [server.ts:Ticket]
- Environment: `TICKETS_FILE`, the ticket file's path, default `./tickets.json` [server.ts:FILE]

## Invariants

- `list_tickets` matches `customer` as a case-insensitive substring, and `open_only` keeps only `status === "open"` [server.ts:list_tickets]
- A new ticket's `id` is the last ticket's `id` plus one (`1` for an empty file), its `status` is `"open"`, and `created` is an ISO timestamp [server.ts:create_ticket]
- A missing ticket file reads as an empty list; malformed JSON throws, and the kit returns it as an `isError` result [server.ts:load]
- No code sets a ticket's `status` to `"done"` [server.ts:create_ticket]
- Neither action sets `risk` or `label`; the header comment shows them set in `kip.config.json` instead [server.ts:create_ticket]

## Side Effects

- Reads `TICKETS_FILE` on every call and rewrites the whole file on `create_ticket`, with no locking [server.ts:load, server.ts:save]
- Takes over the process's stdin and stdout for MCP once started (top-level `await`) [server.ts:serveStdio]

## Verification

- Run: `npm test` from the repository root (no tests cover this example)
