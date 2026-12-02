# Vendored Sandboxes Client

## Overview
A copy of Quiet Robot's Sandboxes SDK, kept here until the published `@quietrobot/sandboxes` package replaces it
(header comment) [sandboxes.ts:Sandboxes]. Its only importer is `../sandbox.ts`, which wraps it as `QuietRobotSandboxes`; nothing in
this folder is re-exported by the package.

## Interface
All internal to the package:
- `class Sandboxes(opts?: { apiKey?, baseUrl?, fetch? })`: `create(opts)`, `get(id)`, `list(status?)`, `execution(id)`, `audit({ before, limit, action })` [sandboxes.ts:Sandboxes]
- `class Sandbox`: `refresh()`, `exec(cmd, opts)`, `files.read/readText/write/remove/list`, `setTimeout(timeoutSec)`, `executions()`, `audit()`, `destroy()` [sandboxes.ts:Sandbox]
- `class SandboxesError(status, code, message)`; `CommandDeniedError` (403, `denied`) [sandboxes.ts:SandboxesError] [sandboxes.ts:CommandDeniedError]
- Types: `EgressMode` (`deny | allowlist | open`), `SandboxInfo`, `Execution` (status `pending_approval | running | completed | denied | failed`), `AuditEvent`, `CreateOptions`, `ExecOptions`, `ClientOptions` [sandboxes.ts:Execution]

HTTP endpoints called, under `{base}/api/v1`:

| Method | Path | Caller |
| --- | --- | --- |
| POST | `/sandboxes` | [sandboxes.ts:Sandboxes.create] |
| GET | `/sandboxes/{id}`, `/sandboxes?status=` | [sandboxes.ts:Sandboxes.get] [sandboxes.ts:Sandboxes.list] |
| GET | `/executions/{id}`, `/audit` | [sandboxes.ts:Sandboxes.execution] [sandboxes.ts:Sandboxes.audit] |
| POST | `/sandboxes/{id}/exec`, `/sandboxes/{id}/timeout` | [sandboxes.ts:Sandbox.exec] [sandboxes.ts:Sandbox.setTimeout] |
| GET/PUT/DELETE | `/sandboxes/{id}/files?path=`, GET `/sandboxes/{id}/files/list` | [sandboxes.ts:Sandbox.files] |
| GET | `/sandboxes/{id}/executions`, `/sandboxes/{id}/audit` | [sandboxes.ts:Sandbox.executions] [sandboxes.ts:Sandbox.audit] |
| DELETE | `/sandboxes/{id}` | [sandboxes.ts:Sandbox.destroy] |

## Invariants
- The constructor throws `Pass apiKey or set QR_API_KEY` when no key resolves; the base URL defaults to `https://sandboxes.quietrobot.ai`, loses a trailing slash and gains `/api/v1` [sandboxes.ts:Sandboxes.constructor]
- Every request sends `Authorization: Bearer <apiKey>`. `string`, `Uint8Array` and `ArrayBuffer` bodies are sent raw; other bodies are sent as JSON with `Content-Type: application/json`. A non-OK response throws `SandboxesError`, with code `http_error` when the body names none. There are no retries [sandboxes.ts:Sandboxes.request]
- `exec` waits only when the status is `pending_approval` and `waitForApproval !== false`; it polls from 1 s, growing by 1.5x to a 5 s cap, for as long as the status is `pending_approval` or `running`, so the deadline also covers an approved command's run time. It gives up after `approvalTimeoutMs` (default 30 min) with `SandboxesError(408, "approval_timeout")`, and throws `CommandDeniedError` on `denied` [sandboxes.ts:Sandbox.exec]

## Side Effects
- Reads `QR_API_KEY` and `QR_BASE_URL` when not passed in [sandboxes.ts:Sandboxes.constructor]
- Network calls through the injected or global `fetch`: remote sandbox create, exec, file write/delete, deadline extension and destroy [sandboxes.ts:Sandboxes.request]
- Timers while polling for approval; calls `onPending` once [sandboxes.ts:Sandbox.exec]

## Verification
- Run: `npm test` (repo root)
- Run: `npm run typecheck`
