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
  default branch on GitHub. Nobody pushes to it directly: it changes only by
  export from the repository Kip is developed in.
* **Working branches** come off the latest `main` (in your fork, if you
  don't have write access here) and are named
  `<type>/<short-description>` in lowercase with hyphens, for example
  `feat/approval-reminders`, `fix/login-redirect`, `docs/getting-started`.
  `<type>` is one of the commit types listed under Commits.
* This applies to every branch, including ones made by bots or other
  tools.
* One topic per branch. Keep it short-lived and delete it once it is closed.
* Never force-push `main`, and never force-push or delete a branch someone
  else is working on.

## Pull requests

* Open a pull request into `main` of `Quiet-Robot/kip`. Its title becomes the
  commit subject, so write it as one (see Commits), for example
  `feat(web): show who approved each step in the activity log`.
* One topic per pull request. Split unrelated work, such as a refactor and a
  bug fix, into separate pull requests. Tests go with the code they cover. A
  tiny cleanup in lines you already touch, such as a variable name, is fine.
* Keep it small enough to review in one sitting. A draft pull request is fine
  for work in progress.
* Fill in the template: what changed, why, and how you checked it.
  `npm run typecheck` and `npm test` must pass.
* Write the title, description, commit messages and code comments in short
  plain words. The title, description and commit messages describe exactly
  what the code changes. Check them again before asking for review.
* It is not merged here. A maintainer brings an accepted pull request into the
  repository Kip is developed in, with you as its author; it arrives here with
  the next export, and the pull request is closed with a link to it.

## Commits

* Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):
  `type(scope): summary`, for example
  `fix(web): keep the footer wordmark on small screens`.
  * Type, one of:
    * `feat` something new
    * `fix` a bug fix
    * `docs` documentation only
    * `test` tests only
    * `refactor` tidier code, same behavior
    * `perf` faster code, same behavior
    * `style` code formatting only, not how the app looks
    * `build` how Kip is built or packaged (Dockerfile, tsconfig.json)
    * `ci` the GitHub workflows
    * `chore` other upkeep, such as dependency updates
    * `revert` undoes an earlier commit
  * Scope, one of these, or none when none fits:
    * `web` the web app (packages/core/src/web)
    * `check` Kip Check
    * `core` the rest of packages/core
    * `cli` the setup, start and demo commands (apps/kip)
    * `integrations`, `plugins` the package of that name
    * `install` install.sh and install.ps1
    * `deps` dependency updates
  * Summary: imperative, starts with a lowercase letter, no period. Keep the
    whole line within 72 characters.
* Add a body only when the why isn't obvious: a blank line, then a few plain
  sentences.
* Sign off each commit (`git commit -s`), see below.

## License and sign-off

Contributions are accepted under the Apache License 2.0 (section 5 of the
license). Please sign off each commit (`git commit -s`) to certify the
[Developer Certificate of Origin](https://developercertificate.org/).

## Reporting a security problem

Please don't open a public issue. See [SECURITY.md](SECURITY.md).

## Code of conduct

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
