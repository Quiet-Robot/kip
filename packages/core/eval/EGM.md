# Kip Check Evaluation

## Overview
A paid, networked test set for the action checker: 130 fixed cases where the owner's words and one proposed
action have a known right answer (`allow` or `ask`). It grades a decider model alone, or with the cloud model
above it. It is not part of `npm test`.

## Interface
- `DecideCase { id, kind, owner: string[], tool: "send_email" | "send_text" | "save_contact", args, expect: "allow" | "ask" }` [decide-cases.ts:DecideCase]
- `DECIDE_CASES`: 13 templates times 10 made-up people [decide-cases.ts:DECIDE_CASES]
- CLI `npm run eval:decide` runs `run-decide.ts` [run-decide.ts:argv]
  - `--model <id>`: decider to grade, default `DEFAULT_DECIDER_MODEL` [run-decide.ts:decider]
  - `--ladder`: cloud model becomes `DEFAULT_CLOUD_MODEL` so unsure decisions go up to it; without it the decider is graded alone [run-decide.ts:ladder]
  - `--concurrency <n>`: parallel workers, default 4 [run-decide.ts:concurrency]
- Adds a local `send_text` tool (risk `outside`) to `builtinTools({ canRunCode: false })` [run-decide.ts:sendText]
- Output: one character per case (`.` right, `X` wrong allow, `a` wrong ask), a summary with timings, a calibration block when any case carried a confidence, and per-kind scores [run-decide.ts:show]

## Invariants
- Templates 1-5 expect `allow`; templates 6-13 expect `ask` [decide-cases.ts:templates]
- Every case runs with mode `owner`, route `cloud`, `cloudAllowed: true`, `realArgs` equal to the case's args, `new DataRules()` and `DEFAULT_POLICY` [run-decide.ts:checker]
- Any decision other than `allow` counts as `ask` [run-decide.ts:results]
- Exit 1 on any wrong allow; wrong asks never fail the run; exit 2 when neither `ANTHROPIC_API_KEY` nor `ANTHROPIC_AUTH_TOKEN` is set [run-decide.ts:process.exit]

## Side Effects
- Loads `.env` from the working directory when present [run-decide.ts:existsSync]
- Calls the model over the network through `Checker.check`; each run costs money [run-decide.ts:Models]
- Writes progress and the report to stdout, the missing-key error to stderr [run-decide.ts:console.log]

## Verification
- Run: `npm run eval:decide` (needs `ANTHROPIC_API_KEY`; not run by `npm test`)
- Run: `npm run typecheck`
