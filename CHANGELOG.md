# Changelog

All notable changes to Kip are listed here. Kip follows
[semantic versioning](https://semver.org).

## Unreleased

- **Small fixes in the web app.** A draft's button says "Approve" when no
  email server is connected, since approving it then doesn't send. A note
  links to its source only when it came from a run. Screen readers announce
  the current page in the menu.
- **Sign-in checks always answer "no" to a wrong guess.** The office
  password, API token, session cookie, gateway signature and webhook token
  are now compared in a way that can't fail, so some wrong guesses no longer
  get an error page instead of a refusal. Every wrong password counts toward
  the wrong-password limit and is logged, including many sent at once.
- **Reads and calculations are checked before they run.** They still need no
  model, but the record and detail checks now look at them: a read of a
  look-alike client's record, or of a date or amount you didn't give, asks
  first. A calculation that uses a number you didn't give, or works out "10%
  off" as 10% of the amount, asks too (`calc.ts`). Drafts are unchanged, and
  tools in `policy.autoAllow` are left alone.
- **Smarter money rules in the policy engine.** Payments still ask by default.
  Turn on `policy.money` to let small payments run on their own when every
  check passes: under your per-payment limit and daily and monthly caps, to a
  payee a person has paid before, to the same bank details, at an amount you
  wrote, an open bill a person entered, a trusted price sheet, or the usual
  amount. New payees and changed bank details always ask, the decision model
  can only add an ask, and every payment that ran on its own is logged with
  the rule that allowed it. The Rules page is now called Policy engine.
- **Kip needs an AI model, and asks for one first.** Without one, every page
  leads to the AI model page until a model is picked, and `kip setup` asks
  for the AI first and won't leave the key or model name for later.
- **The fast check can hand what it isn't sure of to a person.** Set
  `policy.fast.unsure` to `"person"` and Kip Check needs no hosted model at
  all. A yes/no server can add its own detail check (`detail_check: "held"`),
  which asks you even when the score is high. `KIP_FAST_POLICY` in `.env` can
  set the fast check's default; `policy.fast` in `kip.config.json` wins.
- **Each check names its approval** in the activity log, so a check can be
  matched with your answer.
- **A stronger model when Kip Check isn't sure.** An unsure decision-model
  answer now goes to Claude Sonnet once (on Claude), instead of the main model,
  up to 2,000 times a month (`policy.router`). Set `escalateModel` to `""` to
  keep the old ladder. If the fast check fails, Kip skips it for a minute
  rather than waiting on it for every action.
- **Reading the wrong file asks first.** Reads still run without a check,
  except when the owner named a file or folder and Kip is about to read a
  different one (another client's notes, the payroll sheet instead of the
  schedule). Then a person is asked. Tools in `policy.autoAllow` are left
  alone.
- **The detail check reads everyday dates and times.** "Today" and
  "tomorrow" (by this machine's calendar), "8 to noon", "12th to 14th
  January", "instead of 4", "for three days" from a start date, "just not
  Friday", and a weekday inside a name ("the Saturday special") no longer hold
  an action that matches what the owner said.
- **The AI model page.** Pick Kip's model in a few clicks: choose a provider,
  paste a key, press Find models to list what your key can use, and Save. Save
  makes a real test call first and only switches if the model answers and uses
  tools; Kip changes over from its next step, with no restart. Kip Check can
  use the same model or another one, on any provider. Keys are stored
  encrypted with `KIP_SECRET`, never shown again (only their last four
  characters), and kept out of the activity record. `KIP_MODELS_MANAGED=1`
  makes the page read-only. New `.env` shortcuts: `KIP_MODEL_BASE_URL`,
  `KIP_MODEL_API_KEY` and `KIP_CHECKER_MODEL`.
- **Answers show up as Kip writes them.** A run's page now gets live updates
  (server-sent events) instead of reloading every 5 seconds, and Kip streams
  Claude's answer word by word. In a test with a 2.2 second answer, the first
  words showed after 0.8 seconds and the whole answer after 2.3, down from
  5.2. Pages allow one script, Kip's own, by its exact hash; without it the
  page still reloads itself as before. If something between Kip and Claude
  can't pass streams on, Kip asks again for the answer in one piece.
- **Short questions come back sooner.** A short question to Ask Kip uses low
  effort (`quickEffort` under `models.cloud`, default `low`). Jobs that set
  their own effort keep it.
- **Use any AI model.** Besides Claude, Kip now works with Grok (xAI), OpenAI,
  Groq, OpenRouter, Google Gemini, Mistral, DeepSeek, Together AI, local
  servers (Ollama, vLLM, llama.cpp, LM Studio) and anything else that speaks
  the OpenAI Chat Completions API, with tool calling and optional streaming.
  Set `provider` and `model` under `models` in `kip.config.json`, or
  `KIP_MODEL_PROVIDER` and `KIP_MODEL` in `.env`; `kip setup` asks. Kip Check
  can use its own provider (`checker`), so one model can do the work while
  another checks it. Kip Check's rules and checks are the same on every
  model, and any answer it can't verify asks a person. The local route won't
  start pointed at a hosted provider. See [docs/MODELS.md](docs/MODELS.md).
- **The detail check.** Kip Check now asks when a time, date or amount in an
  action isn't the one you gave: you said 10am and the booking is for 11:00,
  you said Friday and the date is a Saturday, you said $340 and the invoice
  says $430. Equal forms match (10am and 10:00, Dec 4 and 2026-12-04), and a
  total built from your own numbers is fine. Code only; it can only ask.
- **Kip Check reads lists and commands the careful way everywhere.** A rule
  on a list (several recipients, every line's price) now holds or refuses
  when **any one** item matches, and allows only when **every** item does,
  the same as command rules. Before, a refuse rule for mail to `@rival.com`
  didn't fire when another recipient was on the same email. If you wrote a
  refuse or ask rule that relied on "every item must match", check its
  examples. Command rules now look past shell words (`then rm`, `do rm`) and
  wrapper options they don't know (`sudo --user bob rm`), a rule can name a
  wrapper or shell itself (`sudo`, `bash`), and an allow rule no longer covers
  a command that writes its output over a file (`echo x > notes.txt`).
- **Tighter checks around the edges of Kip Check.** A web address counts as
  named only when you wrote that host (`acme.com` no longer covers `acme.co`),
  an address with letters from another alphabet always asks, and recipient
  fields with names like `to_email` or `customerPhone` are checked. A
  confidence outside 0 to 1 is never "sure". The fast check can't let an
  action run when you have written rules it hasn't read. Numbers written like
  `1.250,00` are "can't tell" instead of being misread. Kip won't start with a
  wrong `policy.threshold` or a wrong kind of value in the other policy
  settings.
- **Documents stay in step with the folder.** Files you add to or change in
  the documents folder are searchable within a few seconds, without a
  restart. Files you delete drop out of search, so Kip can't quote a price
  sheet that's gone. Only new and changed files are read again.
- **The record check.** Kip Check now asks when an action is aimed at the
  wrong record: a name a letter or two off the one you wrote ("Barker" for
  "Baker"), a file from a look-alike client's folder, or an edit that would
  clear fields you didn't mention. Code only; it can only ask.
- **The fast check.** An optional small yes/no model asked before the decision
  model, which settles only what it is very sure of. Off by default, and
  shadow mode (log only) when first turned on. See
  [docs/RULES.md](docs/RULES.md#the-fast-check).
- **Cheaper Kip Check.** Each check now costs about 40% less on Claude Haiku,
  with the same answers on the test sets. The fixed part of the prompt is cached, the action
  is sent compactly, answers are shorter and capped, and the reviewer gets the
  same treatment. Kip's own conversation turns are cached too.
- **Command rules.** A logic rule can now test the commands an action runs,
  like `{"command": ["git", ["push", "pull"]]}`, to say which commands always
  run, always ask, or are refused. A line with several commands is read the
  careful way: one matching command is enough to hold or refuse it, and every
  command must match to allow it. Commands Kip can't read for sure are "can't
  tell". See [docs/RULES.md](docs/RULES.md#command-rules).
- **Rule examples.** A rule can list actions it must match and must not
  match. Kip checks them every time it starts and won't start if one comes out
  wrong.
- **Kip's reviewer.** An optional second, cheaper AI (Claude Haiku by default)
  looks at actions Kip Check's model wasn't sure about before you're asked. It
  gives a risk level; code lets it approve only low-risk changes you clearly
  asked for, with your words quoted, and refuse only high-risk actions.
  Everything else still comes to you, with its note on the card. It never
  handles money, private data, scheduled sends or new recipients. Off by
  default (`policy.reviewer`). The model is pluggable: point it at your own
  reviewer server or load one from a plugin.

- **Your own logic rules.** `policy.logic` in `kip.config.json` holds if-then
  rules that Kip Check works out in code, before any AI is asked. Tests on the
  action (which tool, its risk, its arguments, who it goes to, what you said)
  combine with all, any and not, and each answers yes, no or can't tell.
  `block` and `ask` rules hold on "can't tell"; `allow` rules only act on a
  sure yes and never get past the money, private data, background-send or
  recipient checks. The Rules page lists them in plain words, and Kip won't
  start with a broken rule. See [docs/RULES.md](docs/RULES.md).
- **Kip Decide.** `POST /api/decide` lets your own code ask Kip's decision
  engine a question with a fixed set of answers and get one back with a
  confidence, or none when it isn't sure. Up to 20 questions are answered at
  the same time.
- **Faster checks for several actions.** When Kip takes several actions in
  one step, Kip Check now decides them all at the same time. They still run in
  order.
- **Confidence report.** `npm run eval:decide` now shows how well the
  decision model's confidence matches how often it's right, and the lowest
  threshold with no wrong allows on the test set.
- **Kip uses Claude Haiku by default.** New installs use `claude-haiku-5-5`,
  the cheapest current Claude model, for everything (it was Claude Opus for
  the main work). Haiku costs about a fortieth as much and answers faster;
  it is less careful on long, many-step jobs. To change an existing install,
  set `"model"` under `models.cloud` in `kip.config.json`, for example to
  `claude-haiku-5-5`, `claude-sonnet-5-5` or `claude-opus-5-5`.
- **Approve a draft right where Kip wrote it.** When a piece of work ends
  with an email draft, the work page shows the email as it will look, with
  **Approve and send**, a way to change it first, and **Ask Kip to change
  it**. The Outbox has the same buttons. A person's approval still has to
  pass the data rules, so a draft can't send private data out.
- **`showUsage: false`** in the config hides how much AI each piece of work
  used, for public demos.
- **Optional decision sharing, off by default.** With `KIP_SHARE_URL` and
  `KIP_SHARE_TOKEN` set, Kip sends each Kip Check decision and what you did
  with it to Quiet Robot, to help train a better decision model. Email
  addresses, phone numbers, contact names, your business name and private
  data are replaced on your machine first. The Rules page shows whether it's
  on. See [docs/SHARING.md](docs/SHARING.md).
- **Outside content can no longer change what Kip trusts.** Saving a note
  with "remember" is now checked like any other change: it's saved only when
  your own words ask for that note, and otherwise waits for a person. A
  contact's address picked up from an email, form or document is saved as
  unverified, so a first send to it still asks, and changing an existing
  contact's email or phone to an address you didn't name asks first. Kip Check
  also reads attendee lists and web addresses as recipients. Text from outside
  can't close the block Kip wraps it in.
- **Integrations can't rate their own actions.** Only the plugins that come
  with Kip are believed when they say an action just reads or drafts. For any
  other integration, each action is checked as an outside action unless
  `risk` in `kip.config.json` says otherwise, or you set
  `"trustDeclaredRisk": true` for an integration you wrote or reviewed. If you
  have a custom integration, list its read-only actions under `risk` so they
  keep running without a check.
- **Sign-in hardening.** Signing out is now a button (a form post), so a link
  on another site can't sign anyone out. Without `KIP_SECRET`, the cookie
  signing key is random at each start instead of being worked out from the
  office password; `kip setup` already writes one. Behind your own reverse
  proxy, set `KIP_TRUST_PROXY=1` so the wrong-password limiter counts each
  visitor instead of the proxy. A sign-in gateway's signed request that
  changes something is accepted once. `send_email` only reuses a draft from
  the same piece of work. Kip prints a clear warning at start when
  `KIP_ALLOW_UNSAFE_LOCAL_EXEC=1`.
- **The demo uses Claude when you have an API key.** With `ANTHROPIC_API_KEY`
  in `.env` or the environment, `kip demo` answers with Claude Haiku
  (`KIP_DEMO_MODEL` to change it). Without a key, the scripted demo now handles
  greetings and "what can you do", answers questions from a fuller set of
  sample documents (prices for common jobs, hours, service area, payment,
  warranty), and says plainly that it's scripted and how to turn on Claude.
- **Kip Check decides more with code and less with AI.** Before any model is
  asked, every email address and phone number an action goes to must appear
  in your own words or in your saved contacts. A new recipient always waits
  for a person.
- **A small, fast model makes the remaining decisions.** Kip Check now asks
  Claude Haiku first (`deciderModel` in `kip.config.json`). It must answer in
  one fixed format, quoting your words. If it isn't sure, the main model is
  asked once, and then a person.
- The Activity page records how long each check took.
- **A test set for Kip Check:** 130 fixed cases (asked-for actions, drafts sent
  too early, the wrong person, planted instructions). `npm run eval:decide`
  grades a decision model on them and fails if it allows anything it
  shouldn't.
- **Free plugins** for spreadsheets, documents, invoices, email and calendar
  ([setup guide](docs/PLUGINS.md)). Each is an MCP server that comes with Kip;
  turn one on with `"use"` in `kip.config.json`. `kip setup` turns on
  spreadsheets, documents and invoices for new installs.
- Integrations can suggest their own risk level and approval-card label; the
  business's config still wins.
- Integration settings can read passwords from `.env` with `"${NAME}"`, so
  they stay out of `kip.config.json`.

## 0.1.0 (2026-11-29)

First public release.

- **Kip Check** stops before anything important: sending, changing records,
  anything you didn't clearly ask for, and anything involving money. Approvals
  are tied to the exact action shown and can only be used once.
- **Change it:** edit an email before approving it. Edits are checked again
  and recorded.
- **Private data rules** recognize Social Security, card and bank numbers,
  passwords and health record numbers. They are hidden from cloud AI, kept on
  your own machine, or refused, and never sent outside.
- **Document search** across PDF, Word (.docx), text, Markdown, CSV and HTML files.
- **Built-in calculator** for exact arithmetic, plus optional Quiet Robot
  Sandboxes for running code in an isolated machine.
- **Activity log** with a hash chain that shows if it was tampered with.
- **Integrations** as MCP servers, with every action going through Kip Check.
- **Add-on jobs** loaded from modules listed under `plugins`.
- **One-command installers** for Mac, Linux and Windows that bring their own
  Node.js, and a no-API-key demo.
- **Rules page** where the owner chooses, per action, whether Kip Check
  decides, a person approves it every time, or it's turned off.
- A guide for [running Kip on your own cloud server](docs/CLOUD.md) with HTTPS.
- Sign-in with an office password, slowed down after repeated wrong guesses,
  and strict security headers. Optional sign-in through your own gateway
  (`KIP_GATEWAY_SECRET`), and `GET /api/runs?since=` for usage reports.
