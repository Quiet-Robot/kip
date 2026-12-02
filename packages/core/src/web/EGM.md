# Owner Web App

## Overview
The Hono app that a business owner and staff sign into: approvals, runs, outbox, contacts, notes, the rules
page, the AI model picker and the activity log, plus the token-guarded JSON API and webhooks. It renders
server-side HTML through an escaping template tag and only reaches the rest of Kip through the `Kip` object
from `../app.ts`.

## Interface
Public (re-exported by `../index.ts`):
- `createServer(kip: Kip, opts: ServerOptions): Hono` [server.ts:createServer]
- `ServerOptions { password, secret?, trustProxy?, apiToken?, gatewaySecret? }` [server.ts:ServerOptions]
- `gatewaySignature(secret, user64, ts, method, path)`: base64url HMAC-SHA256 over `user64.ts.METHOD.path` (path includes the query) [server.ts:gatewaySignature]
- `GATEWAY_MAX_AGE_MS = 60_000` [server.ts:GATEWAY_MAX_AGE_MS]

Routes, in registration order (session-free first):

| Route | Purpose | Source |
| --- | --- | --- |
| `POST /hooks/:job/:token` | Webhook: starts a background run with the body as untrusted input | [server.ts:createServer] |
| `GET /api/jobs`, `POST /api/jobs/:id/runs` | List jobs; start a run (`{input?, wait?}`) | [server.ts:createServer] |
| `GET /api/runs`, `GET /api/runs/:id` | Runs updated after `since` (`limit` default 500, max 1000; 400 on a bad `since`); one run through `publicRun` | [server.ts:createServer] [server.ts:publicRun] |
| `POST /api/decide` | Kip Decide: one question or a `{questions: [...]}` batch | [server.ts:createServer] |
| `GET /api/approvals`, `GET /api/audit` | Pending approvals; audit events with chain status | [server.ts:createServer] |
| `GET/POST /login`, `GET/POST /logout` | Sign in and out | [server.ts:createServer] |
| `GET/POST /settings/ai` | Model picker; `do=reset\|find\|test\|save` | [models.ts:modelRoutes] |
| `GET /`, `GET/POST /jobs/:id`, `GET /runs`, `GET /runs/:id` | Home, job form, run list, run detail | [server.ts:createServer] |
| `GET /runs/:id/events` | Server-sent events (`text`, `change`) | [server.ts:createServer] |
| `POST /runs/:id/reply`, `POST /runs/:id/stop` | Reply to or stop a run | [server.ts:createServer] |
| `GET /approvals`, `POST /approvals/:id` | Approve or deny, with optional `edit_*` changes | [server.ts:createServer] |
| `GET /outbox`, `POST /outbox/:id/send`, `POST /outbox/:id/sent` | Outbox; send a draft; mark sent by hand | [server.ts:createServer] |
| `GET /contacts`, `GET/POST /notes`, `POST /notes/:id/delete` | Contacts and notes | [server.ts:createServer] |
| `GET /rules`, `POST /rules/actions`, `POST /rules/bills`, `POST /rules/bills/:id/cancel` | Policy page, per-tool modes, bills | [server.ts:createServer] |
| `GET /activity`, `GET /activity.json` | Audit log page and export | [server.ts:createServer] |

Internal helpers: `html`, `raw`, `esc`, `Html`, `page`, `accessible`, `LIVE_SCRIPT`, `LIVE_SCRIPT_HASH`
[html.ts:html]; `presentAction`, `detailsOf`, `editableFields`, `emailPreview`, `friendlyWhen`, `md`, `parseRowText`, `humanize`, `fileTitle`
[present.ts:presentAction]; `draftContext`, `parseEmail`, `figuresFor` [context.ts:draftContext];
`modelRoutes` [models.ts:modelRoutes].

## Invariants
- Routes registered before the session guard (`/hooks/*`, `/api/*`, `/login`, `/logout`) need no session; every later route needs a session cookie or a valid gateway sign-in [server.ts:who]
- `/api/*` needs `Authorization: Bearer <apiToken>` in constant time; without a configured `apiToken` it always returns 401 [server.ts:createServer]
- A webhook token must exist in `config.webhooks[job]`, be at least 24 chars, not start with `replace-`, and match in constant time, else 404; the payload is passed only as `untrusted`, cut to 20,000 chars [server.ts:createServer]
- `createServer` throws when `gatewaySecret` is shorter than 32 chars; gateway headers are ignored without it [server.ts:createServer] [server.ts:fromGateway]
- Gateway sign-in: timestamp within `GATEWAY_MAX_AGE_MS` either way, constant-time signature match, and a non-GET signature is accepted once [server.ts:fromGateway]
- Session cookies are `name64.exp.sig` with a constant-time HMAC check; the signing secret is `opts.secret` or 32 random bytes, never the password [server.ts:fromCookie]
- Session POSTs whose `Origin` host differs from the request host get 403; `POST /login` is registered before that guard [server.ts:createServer]
- Login lockout per address from the 5th failure: `min(2^(count-5), 60)` minutes, 429 while locked; `X-Forwarded-For` is used only with `trustProxy` [server.ts:createServer] [server.ts:addressOf]
- Bodies over 2 MiB get 413; CSP allows only the hashed inline script and `frame-ancestors 'none'` [server.ts:createServer] [html.ts:LIVE_SCRIPT_HASH]
- `html` escapes every interpolated value that is not `Html`; `raw()` is the only bypass [html.ts:html]
- Session pages redirect to `/settings/ai` until a cloud or local model exists, except in demo mode [server.ts:createServer]
- Redirect targets are checked, so there is no open redirect. The outbox routes use the fixed `backTo` patterns. `POST /approvals/:id` accepts any same-origin path that does not start with `//` or `/\` [server.ts:backTo] [server.ts:createServer]
- `POST /rules/actions` accepts only `TOOL_MODES` and refuses `decide` for a money tool the money rules do not cover [server.ts:createServer]
- `POST /settings/ai` returns 409 when settings are managed or in demo, and GET shows a notice instead; save applies only if every role's model test passes; a typed key lives in memory for 30 minutes, bound to its user, and is never rendered back [models.ts:modelRoutes] [models.ts:DRAFT_MS]
- Action details and editable fields hide id, token and similar keys, plus `sheet` and `allow_overlap`. `editableFields` also skips `file` [present.ts:HIDDEN] [present.ts:editableFields]
- `/runs/:id/events` sends a `: still here` keep-alive every 15 s and closes after 100 s. A finished run gets one `change` event [server.ts:createServer]
- Gateway sign-in logs `person.signed_in` at most once an hour per person, keeps used signatures for 2x `GATEWAY_MAX_AGE_MS`, and cuts names to 60 chars, the same as the login form [server.ts:fromGateway]
- `POST /notes` cuts text to 500 chars. `POST /rules/bills` takes a payee of up to 120 chars, a positive amount with at most 2 decimals and a reference of up to 60 chars, and it saves nothing while money rules are off [server.ts:createServer]

## Side Effects
- Sets and deletes the `kip_session` cookie (httpOnly, SameSite=Lax, 12 h; Secure on https or `KIP_HTTPS=1`); `cache-control: private, no-store` by default [server.ts:createServer]
- Reads `KIP_HTTPS`, and `${NAME}` references in the email integration's sender settings [server.ts:fromLine]
- SQLite reads of `approvals`, `outbox`, `runs`, `contacts`, `notes`, `docs`; direct writes to `outbox` (mark sent) and `notes` [server.ts:createServer] [context.ts:seenIn]
- Writes through `Kip`: engine start, reply, stop, decide, sendDraft; bills; tool modes; model settings [server.ts:createServer] [models.ts:modelRoutes]
- Audit events such as `person.signed_in`, `person.sign_in_failed`, `decide.asked`, `outbox.sent_by_hand`, `memory.added`, `memory.forgotten`, `money.bill_added`, `money.bill_canceled` [server.ts:createServer]
- Model calls through Kip Decide and the model picker's list and test [server.ts:createServer] [models.ts:modelRoutes]
- Rendering an approval card for an `<integration>__update_row` action calls that integration's `__read_spreadsheet` tool live, with a 3 s timeout and a cache of up to 500 entries [server.ts:createServer]
- In-memory process state: login failures, used gateway signatures, model-key drafts, spreadsheet preview cache [server.ts:createServer] [models.ts:drafts]

## Verification
- Run: `npm test` (repo root)
- Run: `npm run typecheck`
