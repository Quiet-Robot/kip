# Kip architecture

Kip is a private AI helper for a small business. It does routine office work
(quotes, new inquiries, follow-ups, finding things in documents) and stops for
a person before anything important. It runs on the client's own box or in
their own cloud account. Code it writes runs in Quiet Robot Sandboxes.

## One request, start to finish

```
 owner (web app)  ─┐
 web form (hook)  ─┼─▶ Engine.start ─▶ data rules scan ─▶ route: cloud model or local model
 schedule         ─┘        │                                   (redact private values for cloud)
                            ▼
                 ┌──── model turn (Claude, or any OpenAI-compatible model) ◀────────────────┐
                 │          │ wants to use tools                                            │
                 │          ▼                                                               │
                 │   Kip Check, for each action                                             │
                 │     1. policy engine (code): risk level, data may not leave, money asks,  │
                 │        background may not send, blocked tools                             │
                 │        + grounding: every recipient named by the owner or saved          │
                 │     2. small decision model: "do the owner's words cover this?"          │
                 │        sees owner words + rules + action only; must quote; server         │
                 │        verifies quote; unsure = ask; local unsure → escalate to Claude    │
                 │     3. reviewer (optional): risk + authorization for what 2 held;        │
                 │        code approves only low risk with a real quote, refuses only high   │
                 │          │                                                               │
                 │   allow ─┼─▶ run tool (built-in, Sandboxes, or MCP integration)          │
                 │   block ─┼─▶ "not allowed: why" back to the model                        │
                 │   ask  ──┴─▶ approval card; run saved as waiting_approval                 │
                 │                  │ person approves (bound to exact args, once) / declines │
                 │                  ▼                                                       │
                 │   all actions answered → results screened (redact / withhold) ──────────┘
                 │
                 └──── no more tools → summary for the owner; owner can reply to continue
```

Every arrow above writes a line to the audit log. Each line carries the hash
of the one before it, so an edited or deleted line shows up on the Activity
page as "log altered at entry N".

## Pieces (`packages/core/src`)

| File | What it does |
|---|---|
| `engine.ts` | The persisted loop. Saves the conversation after every step, so a run can wait hours for an OK and survive a restart. Checks all tool calls of a turn at the same time, runs the allowed ones in order, and holds the turn until every call has an answer, then sends all results back in one message. |
| `checker.ts` | Kip Check: the policy engine (fixed rules, the owner's logic rules and the grounding check (every recipient must be named by the owner or be a saved contact)), then the isolated decision model with the quote check. The decision model is small and fast (`deciderModel`, default `claude-haiku-5-5`, forced to answer through one strict `decide` call with thinking off); an unsure answer goes to the main model once, then to a person. |
| `apprentice.ts` | Apprentice mode, off by default: the policy engine's first rule refuses all but reads and calculations, and the apprentice log notes what Kip Check would have decided. Daily questions and a starter setup worked out by code from the owner's answers (docs/APPRENTICE.md). |
| `reviewer.ts` | Kip's reviewer, off by default: a second, cheaper model looks at what the decision model held and gives a risk level, how clearly the owner authorized it, and approve, deny or hold. Code approves only low-risk actions of kinds the owner allows, with a verified quote; refuses only high-risk ones; everything else, and any failure or timeout, goes to a person. Pluggable: Claude, a reviewer server (`url`), or a plugin's own model. |
| `commands.ts` | Reads the shell commands in an action (POSIX quoting and separators; anything it can't read for sure is "can't tell") and matches them against command patterns for the logic rules. |
| `logic.ts` | The owner's logic rules: tests combined with all/any/not in three values (yes, no, can't tell), validated at startup. Block and ask rules run after the first fixed rules, allow rules after the grounding check; "can't tell" never allows (docs/RULES.md). |
| `decide.ts` | Kip Decide: multiple-choice questions from the owner's own code (`POST /api/decide`), answered by the decider model through a forced tool whose answer is an enum, with the same ladder and data rules. Up to 20 at once, in parallel. |
| `calibration.ts` | Compares a model's stated confidence with how often it was right (buckets, calibration error, Brier score, safe threshold). Used by `npm run eval:decide`. |
| `sharing.ts` | Optional, off by default: queues each Kip Check decision with what the person did, replaces personal data first, and sends batches to Quiet Robot's write-only collection address (`KIP_SHARE_URL`, `KIP_SHARE_TOKEN`; docs/SHARING.md). |
| `datarules.ts` | Per-client private data rules: `keep_local`, `redact` or `block`, plus whether each kind may leave the business. Pattern based on purpose: predictable and testable. |
| `models.ts` | Two routes (cloud, local) and two roles (worker, Kip Check), each on any provider. Claude is the default (`claude-haiku-5-5`; server-side fallbacks on for Sonnet and Opus). The local route takes any server that speaks the Anthropic Messages API or the OpenAI Chat Completions API, and refuses a hosted provider. See [MODELS.md](MODELS.md). |
| `providers.ts` | The OpenAI Chat Completions adapter (xAI Grok, OpenAI, Groq, OpenRouter, Gemini, Mistral, DeepSeek, Together, Ollama, vLLM, llama.cpp, LM Studio, any compatible server): translates Kip's conversation to and from that format, with forced tool calls for Kip Check and optional streaming. It decides nothing about safety; a wrong-shaped answer reaches Kip Check as "no clear answer". |
| `sandbox.ts` | Runs code in Quiet Robot Sandboxes: one sandbox per step, no internet, destroyed after. `local-dev` runs code on the host and is off unless a developer turns it on. |
| `tools/builtin.ts` | Documents search (SQLite full-text), contacts, email drafts and sending, code in a sandbox, notes. |
| `integrations.ts` | Loads MCP servers from config, including the free plugins in `packages/plugins` (`"use"`). Each tool gets a risk level and a plain-language label. |
| `audit.ts` | Hash-chained activity log with verify and export. |
| `web/` | The owner's web app (server-rendered, no outside requests) and the JSON API and webhooks. |
| `db.ts` | One SQLite file (`node:sqlite`, no native modules). |

## Prior art

Kip's approach to permission builds on ideas published by others:

* **n8n's Nod** (Apache-2.0, [nod.n8n.io](https://nod.n8n.io/)): check every
  action against the owner's request and rules; make the checker quote the
  words that allow an action and verify the quote in code; never let pages,
  emails or tool results grant permission; bind each approval to the exact
  action and use it once; limit background work to reads and drafts; learn
  memory only from the owner's own messages. Kip reimplements these ideas in
  its own code; no Nod code is used.
* **OpenAI Codex** (Apache-2.0, [github.com/openai/codex](https://github.com/openai/codex)):
  command rules written as the first words of a command with alternatives,
  where the strictest matching rule wins; example commands that each rule must
  and must not match, checked when the rules load; and an automatic reviewer
  that assesses risk and the user's authorization before a person is asked,
  and fails closed. Kip adapts these ideas for office work in its own code; no
  Codex code is used.
* **Typed decision models and their evaluations**: ask the checker one typed
  question (covered or not, a quote, a confidence) and let the application's
  code enforce the policy; escalate only low-confidence answers to a bigger
  model; keep a policy engine in code in front of any model, because surrounding text can
  flip a model's answer.

## What's deliberately simple in v1

* One shared office password for the web app (with each person's name for the
  log). Per-person accounts and roles come later.
* Text documents only for search (`.txt .md .csv .json .html .eml ...`). PDFs,
  Word and scans need an extraction step.
* Email "send" marks the message approved in the outbox unless a mailer is
  plugged in (`createKip(..., { mailer })`). No SMTP or Gmail connection yet.
* One process, one SQLite file, schedules checked once a minute.

## Build order

1. ✅ Core loop, data rules, Kip Check, approvals, audit log, SQLite store.
2. ✅ Built-in tools, Sandboxes runner, MCP integrations, owner web app, webhooks, schedules.
3. ✅ Plugins for add-on jobs and tools (Quiet Robot's ready-made jobs for quoting,
   intake, follow-ups and document answers ship as a separate add-on).
4. ✅ Free plugins: spreadsheets, documents (PDF and Word), invoices, email
   (IMAP and SMTP) and calendar (CalDAV), each an MCP server.
5. Next: Google and Microsoft sign-in for Gmail, Outlook and their calendars,
   per-person accounts, a real local model on a client box, an eval set of real
   tool calls with planted-context attacks (run against the local and cloud checkers).
6. Then: packaging (Docker image, installer for an office mini PC).
