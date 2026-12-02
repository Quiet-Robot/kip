# Built-in Tools

## Overview
The tools Kip's helper loop can call by default: document search and reading, contacts, email drafts and sends,
a safe calculator, sandboxed code and owner-backed notes. Each tool declares a `Risk` level that the action
checker (`../checker.ts`) keys its fixed rules off. Tools touch the SQLite store through the `Db` handed in on
`ToolContext`; they never read env vars.

## Interface
Public (re-exported by `../index.ts`):
- `type Risk = "read" | "draft" | "compute" | "change" | "outside" | "money"` [types.ts:Risk]
- `ToolContext { db, audit, runId, sandbox, config, ownerText, mode: "owner" | "background", approvedBy? }` [types.ts:ToolContext]
- `Tool { spec, risk, describe(args), run(args, ctx): Promise<string>, source?, recipientArgs?, savesRecipient?, commandArgs? }` [types.ts:Tool]
- `defineTool(t): Tool`: sets `source` to `"built-in"` unless the tool gives its own [types.ts:defineTool]
- `str(v, fallback = "")`, `clip(s, n = 80)`: argument coercion and ellipsis clipping [types.ts:str] [types.ts:clip]
- `builtinTools({ mailer?, canRunCode? }): Tool[]` [builtin.ts:builtinTools]
- `indexFolder(db, folder)`: re-indexes a folder into full-text search; returns `{ indexed, unchanged, removed, skipped, problems }` [builtin.ts:indexFolder]
- `addDocument(db, path, title, body)`: replaces the `docs` row for a path [builtin.ts:addDocument]
- `type Mailer = (msg: { to, subject, body }) => Promise<void>` [builtin.ts:Mailer]

Built-in tools (name, risk):

| Tool | Risk | Does | Source |
| --- | --- | --- | --- |
| `search_documents` | read | Full-text search over `docs`, path plus snippet | [builtin.ts:searchDocuments] |
| `list_documents` | read | Lists doc paths, optionally under one folder, with From/Subject hints | [builtin.ts:listDocuments] |
| `read_document` | read | Returns a stored document body by path | [builtin.ts:readDocument] |
| `find_contacts` | read | Contacts by query, status or `stale_days` | [builtin.ts:findContacts] |
| `save_contact` | change | Adds or updates a contact (`savesRecipient: true`) | [builtin.ts:saveContact] |
| `draft_email` | draft | Inserts an `outbox` row with status `draft` | [builtin.ts:draftEmail] |
| `send_email` | outside | Sends through the `Mailer`, or marks the row approved when none is set | [builtin.ts:sendEmailTool] |
| `calculate` | compute | Arithmetic via `calculate()`, source `"kip"` | [builtin.ts:calculateTool] |
| `run_code` | compute | Python or shell in `ctx.sandbox` | [builtin.ts:runCode] |
| `remember` | change | Saves a note backed by an owner quote | [builtin.ts:rememberFact] |

Exported by the modules but not re-exported by `../index.ts`: the tool constants in the table, `sendEmailTool(mailer?)` [builtin.ts:sendEmailTool], and `documentText(path)`, which extracts text from text files, `.pdf` (unpdf) and `.docx` (mammoth)
[builtin.ts:documentText]; `calculate(expr)` with functions `round, floor, ceil, abs, sqrt, min, max, sum, avg`
[calc.ts:calculate] [calc.ts:FNS].

## Invariants
- `run_code` is left out only when `canRunCode === false`; `undefined` keeps it [builtin.ts:builtinTools]
- `save_contact` sets `verified = 1` only when `approvedBy` is set, or when an email or phone is given and the owner's own text contains each one given (the email, and the phone's last 10 digits, at least 7 digits); only verified contacts count as known recipients. An update keeps the old flag unless email or phone changed [builtin.ts:saveContact]
- `remember` refuses unless `approvedBy` is set or `quoteIsGenuine(owner_quote, ownerText)` holds [builtin.ts:rememberFact]
- `send_email` reuses `draft_id` only for a row of the same run whose status is not `sent`; the approved to/subject/body overwrite the draft [builtin.ts:sendEmailTool]
- `calculate` never uses `eval`; it rejects input over 2000 chars, unknown functions, leftover characters and non-finite results, and strips `$`, thousands commas, `×` and `÷` [calc.ts:calculate]
- `indexFolder` skips dotfiles, `~$` files, unknown extensions, `.pdf`/`.docx` over 25,000,000 bytes and text over 2,000,000 bytes; a file whose `mtime_ms` and `size` match `doc_files` is unchanged [builtin.ts:indexFolder]
- `indexFolder` removes only paths tracked in `doc_files`, so documents added with `addDocument` survive a re-index [builtin.ts:indexFolder]
- Read tools look paths up in the database and never touch the filesystem [builtin.ts:readDocument]
- Output caps: `search_documents` 10 results (default 5), `list_documents` 200 paths, `read_document` 40,000 chars, `find_contacts` 50 rows, `run_code` 60 s timeout with stdout 8,000 and stderr 4,000 chars [builtin.ts:searchDocuments] [builtin.ts:listDocuments] [builtin.ts:readDocument] [builtin.ts:findContacts] [builtin.ts:runCode]

## Side Effects
- Filesystem reads (`readdirSync`, `statSync`, `readFileSync`) while indexing; dynamic import of `unpdf` and `mammoth` [builtin.ts:indexFolder] [builtin.ts:documentText]
- SQLite: `docs` and `doc_files` (index, search, read), `contacts` (find, save; `last_contact_at` after a send), `outbox` (draft, approved, sent, failed), `notes` (remember) [builtin.ts:addDocument] [builtin.ts:saveContact] [builtin.ts:sendEmailTool] [builtin.ts:rememberFact]
- Audit events `memory.refused` and `memory.added` [builtin.ts:rememberFact]
- Email through the injected `Mailer` [builtin.ts:sendEmailTool]
- Code execution through `ctx.sandbox.run` [builtin.ts:runCode]

## Verification
- Run: `npm test` (repo root)
- Run: `npm run typecheck`
