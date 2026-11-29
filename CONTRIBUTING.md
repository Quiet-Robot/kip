# Contributing to Kip

Thanks for helping. Kip is licensed under the Apache License 2.0.

## Setup

```bash
npm install
npm run typecheck
npm test
npm run demo   # click through the app with a scripted model, no API key
```

Node 22.13 or later. No database server is needed: Kip uses the SQLite built
into Node.

## Ground rules

* **Safety first.** Changes to `checker.ts`, `datarules.ts`, `engine.ts` or
  the approval flow need a test that shows the unsafe case is still stopped.
  Prompt-injection cases belong in `packages/core/test/kip.test.ts`.
* **The checker must stay isolated.** It sees only the owner's words, the
  business's rules and the proposed action. Never pass tool results, documents
  or outside content to it.
* **Fail closed.** If something is unsure, missing or broken, the answer is
  "ask a person", never "allow".
* **Plain words in the app.** Kip's users run small businesses. No jargon in
  anything they see.
* **Packages stay independent.** `packages/core` and `packages/integrations`
  never import from `apps/`.
* No secrets, client names or client data in code, tests or fixtures.

## Building an integration

See `packages/integrations/README.md`. An integration is an MCP server; every
action declares whether it only reads, and Kip checks every call.

## Branches

* **`main`** is the only long-lived branch. It always works, and it is the
  default branch on GitHub. Nobody pushes to it directly; every change arrives
  through a pull request.
* **Working branches** come off the latest `main` (in your fork, if you
  don't have write access here) and are named
  `<type>/<short-description>` in lowercase with hyphens, for example
  `feat/approval-reminders`, `fix/login-redirect`, `docs/getting-started`.
  * `feat/` something new
  * `fix/` a bug fix
  * `docs/` documentation only
  * `chore/` upkeep: dependencies, tooling, cleanup
* This applies to every branch, including ones made by bots or other
  tools.
* One topic per branch. Keep it short-lived and delete it once it is merged.
* Never force-push `main`, and never force-push or delete a branch someone
  else is working on.

## Pull requests

* Open a pull request into `main` of `Quiet-Robot/kip`. Use a plain-language
  title that says what changes, for example "Show who approved each step in
  the activity log".
* Fill in the template: what changed, why, and how you checked it.
  `npm run typecheck` and `npm test` must pass.
* Keep it small enough to review in one sitting. A draft pull request is fine
  for work in progress.
* Bring your branch up to date with `main` before merging (merge `main` into it;
  don't rewrite shared history).
* Merge with **Squash and merge**, so each pull request becomes one commit on
  `main`, then delete the branch.

## Commits

* Write the subject as a short sentence in the imperative: "Fix the footer
  wordmark on small screens", not "fixed stuff".
* Sign off each commit (`git commit -s`), see below.

## License and sign-off

Contributions are accepted under the Apache License 2.0 (section 5 of the
license). Please sign off each commit (`git commit -s`) to certify the
[Developer Certificate of Origin](https://developercertificate.org/).

## Reporting a security problem

Please don't open a public issue. See [SECURITY.md](SECURITY.md).

## Code of conduct

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
