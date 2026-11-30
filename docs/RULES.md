# Your own rules, Kip's reviewer, and Kip Decide

Kip Check decides, for every action Kip wants to take, whether it runs, waits
for a person, or is refused. Most of that is code: fixed rules, then the
recipient check, and only then a small decision model. This page covers what
you can add yourself:

- **Logic rules**: if-then rules in `kip.config.json` that code works out
  exactly, before any AI is asked, including **command rules** for actions
  that run commands, and **examples** that test each rule when Kip starts.
- **Kip's reviewer**: a second, cheaper AI that looks at what Kip Check's
  model wasn't sure about, so you're asked less often.
- **Kip Decide**: the same decision engine, open to your own code through the
  API, for any question with a fixed set of answers.

## Logic rules

A rule says what to do when a test about an action is true:

```json
"policy": {
  "logic": [
    {
      "if": { "all": [{ "tool": "invoices__make_invoice" }, { "not": { "arg": "items.*.unit_price", "atMost": 2000 } }] },
      "then": "block",
      "why": "Invoice lines over $2,000 are made in the office, not by Kip."
    },
    {
      "if": { "all": [{ "risk": "outside" }, { "ownerSaid": ["draft", "don't send"] }] },
      "then": "ask",
      "why": "You said draft."
    },
    {
      "if": { "all": [{ "tool": "sheets__update_row" }, { "arg": "file", "is": "schedule-this-week.csv" }, { "not": { "arg": "values.status", "is": "cancelled" } }] },
      "then": "allow",
      "why": "Kip may keep this week's schedule up to date."
    }
  ]
}
```

The Rules page lists your rules in plain words, and Activity shows "your rule"
next to every decision one of them made.

### Yes, no, or can't tell

Every test answers **yes**, **no** or **can't tell**. "Can't tell" comes up
when a detail is there but can't be read the way the rule needs, like an
amount of "call me" for a rule on amounts, or a rule on recipients for an
action that has none. A detail the action doesn't carry at all is a plain no.

Tests combine like this (three-valued, or Kleene, logic):

| | |
|---|---|
| `all` (and) | no if any part is no; otherwise can't tell if any part can't tell; otherwise yes |
| `any` (or) | yes if any part is yes; otherwise can't tell if any part can't tell; otherwise no |
| `not` | swaps yes and no; can't tell stays can't tell |

What a rule does with its answer is lopsided on purpose, so that "can't tell"
always lands on the careful side:

| `then` | yes | can't tell | no |
|---|---|---|---|
| `block` | refused | a person decides | next rule |
| `ask` | a person decides | a person decides | next rule |
| `allow` | runs, no AI asked | Kip Check's model decides | next rule |

### Where rules sit in Kip Check

1. Fixed rules refuse what is turned off and private data that may not leave.
2. Your `block` and `ask` rules. A `block` that is surely true refuses even
   an action that would otherwise ask (like money).
3. The rest of the fixed rules: money always asks, scheduled work may not send
   without a person, and reading, drafting and math run on their own.
4. The recipient and record checks: every email address, phone number and web
   address an action goes to must be named by you or be a saved contact, and
   the record it acts on must be the one you named. A name a letter or two off
   yours ("Barker" when you wrote "Baker"), a file from a look-alike client's
   folder, or an edit that would clear fields you didn't mention all ask you.
   So does a time, date or amount that isn't the one you gave: you said 10am
   and the booking is for 11:00, you said $340 and the invoice says $430.
   This check is silent when you gave no such detail, or when the amount is
   worked out (a discount, tax, a rate).
5. Your `allow` rules. One that is surely true allows without asking the model.
6. The fast check, if you turned it on (below).
7. The decision model (Claude Haiku by default, then the main model once if
   it's unsure).
8. Kip's reviewer, if you turned it on (below), then a person.

So an `allow` rule can skip the AI, but never the money rule, the private data
rules, the background-send rule or the recipient check. When a person edits an
action before approving it, the edited version must still pass your `block`
rules.

### Tests

| Test | Yes when |
|---|---|
| `{ "tool": "send_email" }` or a list | the action is one of these |
| `{ "risk": "outside" }` or a list | the action's risk is one of `read`, `draft`, `compute`, `change`, `outside`, `money` |
| `{ "mode": "background" }` | it's scheduled or automatic work (`"owner"`: someone asked in chat) |
| `{ "recipients": "named" }` | everyone it goes to was named in your words (`"contacts"`: is a saved contact; `"known"`: either). Can't tell if it goes to no one |
| `{ "ownerSaid": "draft" }` or a list | your words for this work include that word or phrase |
| `{ "arg": "to", "endsWith": "@acme.com" }` | the action's argument passes the comparison |
| `{ "command": ["git", "push"] }` | the action runs a command starting with these words (see command rules below) |

An `arg` test takes one comparison: `is`, `in` (a list), `contains`,
`startsWith`, `endsWith`, `matches` (a pattern), `over`, `under`, `atLeast`,
`atMost`, or `present` (true or false). Text comparisons ignore case. Numbers
are read from text like `"$1,250.00"`; anything else, including a number
written another way like `"1.250,00"`, is "can't tell". Use dots for nested
arguments (`"values.status"`, `"lines.0.amount"`) and `*` for the items of a
list (`"items.*.unit_price"`).

When an argument is a list (several recipients, every line's price), the test
is read the careful way, like a command test:

| In a rule that | the test is yes when |
|---|---|
| refuses or asks | **any one** item passes |
| allows | **every** item passes |

Under a `not`, the two swap. So a refuse rule for mail to `@rival.com` still
refuses when one of three recipients is there, an allow rule for mail to
`@acme.com` allows only when all of them are, and "ask about any line over
$2,000" is simply `{ "arg": "items.*.unit_price", "over": 2000 }`.

Start each rule with a `tool` or `risk` test so it only applies where you mean
it to. Kip won't start if a rule has a mistake, and the error says where.

### Command rules

Some actions run commands: Kip's `run_code` step with shell code, or an
integration whose action takes a `command`, `cmd` or `script` (an
integration can name more with `commandArgs`). A `command` test says which
commands always run, always ask, or are refused:

```json
{ "if": { "command": ["rm", ["-r", "-rf", "-fr"]] }, "then": "block",
  "why": "Kip doesn't delete folders. Move them to the archive folder instead." },
{ "if": { "command": ["git", ["push", "pull"]] }, "then": "ask" },
{ "if": { "all": [{ "tool": "office__exec" }, { "command": "ls" }] }, "then": "allow" }
```

A pattern is the first words of a command, in order. A word written as a list
means any one of those words, so `["git", ["push", "pull"]]` matches
`git push origin main` and `git pull`, but not `git status`. `"git push"` is
short for `["git", "push"]`.

One shell line can hold several commands (`ls && rm -rf old`), so a command
test is read the careful way:

| In a rule that | the test is yes when |
|---|---|
| refuses or asks | **any one** command matches. The program counts by its name, so `/bin/rm`, `sudo rm` and `then rm` are all `rm` |
| allows | **every** command matches, word for word, with nothing in front, and none sends its output over a file (`echo x > notes.txt` is "can't tell"; `2>&1` and `> /dev/null` are fine) |

Under a `not`, the two swap. So an allow rule for `ls` never lets
`ls && rm -rf old` through, and a refuse rule for `rm` catches it.

Commands Kip can't read for sure are "can't tell": a command inside `$( )` or
backticks, `sh -c "..."`, `eval`, a here-document, a program named by a
variable, or an unclosed quote. As always, "can't tell" holds a refuse or ask
rule and never allows. Python code has no shell commands to read, and `run_code`
always runs in a sandbox with no internet.

When a refuse rule says what to do instead in its `why`, Kip is told that and
can try the other way.

### Examples: test a rule before it decides anything

A rule can carry actions it must match and actions it must not. Kip works them
out every time it starts and won't start if one comes out wrong:

```json
{
  "if": { "all": [{ "tool": "send_email" }, { "arg": "to", "endsWith": "@acme.com" }] },
  "then": "allow",
  "examples": {
    "match":    [{ "tool": "send_email", "args": { "to": "sara@acme.com" } }],
    "notMatch": [{ "tool": "send_email", "args": { "to": "sara@acme.com.evil.test" } }]
  }
}
```

An example takes `tool`, and may give `args`, `risk`, `mode` (`"owner"` or
`"background"`) and `ownerSaid` (what you said, for `ownerSaid` and
`recipients` tests). It uses the risk of the action with that name; give it a
`risk` when that action isn't installed. An example is read the same careful
way as the rule, so an allow rule for `ls` can list `ls; rm x` under
`notMatch`. The Rules page shows how many examples each rule has.

## The fast check

The fast check is a small, quick yes/no model asked before Kip Check's
decision model. When it is very sure your words cover an action, the action
runs without waiting for the decision model; anything less sure goes on to
the decision model as before. The fast check doesn't read your written rules
(`ownerRules`), so if you have any it can hold an action but not let one run;
the decision model, which does read them, still decides. It's off unless you
turn it on:

```json
"policy": {
  "fast": { "on": true, "url": "https://your-model.example/v1/decide", "model": "my-model-1", "shadow": true, "unsure": "model" }
}
```

Put its token in `KIP_FAST_TOKEN` in `.env`. Start in **shadow mode** (the
default): Kip asks it beside the decision model and writes its answer to the
activity log, but it decides nothing. Turn `shadow` off only once its answers
have matched the decision model's on your own traffic.

It runs after the fixed rules, your rules, and the recipient and record
checks, so it can never approve money, private data, new recipients or
anything those held. A timeout, an error or an odd answer goes on to the
decision model.

**What it sends, and where.** For each action that reaches it, Kip sends the
owner's messages for that run and the one action as text, with private data
replaced by placeholders like `[SSN_1]`, to the address in `url`. If that
address is another company's service, that company receives those messages
and actions. A fast check that runs elsewhere (`"cloud"`) is skipped for work
whose data must stay on this machine.

**When it isn't sure.** By default an action it isn't sure about goes on to
Kip Check's decision model. Set `"unsure": "person"` to send it to a person
instead; then Kip Check needs no hosted model at all. A timeout or error is
treated the same way.

### Sithu, Quiet Robot's decision model

Sithu is Quiet Robot's own decision model, fine-tuned from an open model on
our own data and trained for exactly this question. Its weights are private:
it is planned for hosted Kip and Kip Enterprise, which give Kip its address.
When Kip has that address (`KIP_SITHU_URL` in `.env`, with `KIP_SITHU_TOKEN`),
Sithu is the fast check by default: on, deciding rather than watching, and
letting an action through only when it is at least 99% sure. When it is 98%
sure or more that you didn't ask for an action (a score of 0.02 or less), you
are asked straight away, without the decision model. When its own detail check
finds a time, date or amount that doesn't match your words, you are asked even
if it is sure. Anything in between goes to the decision model, or to a person
with `KIP_SITHU_UNSURE=person`. Every check records Sithu's score and, when
you were asked, which approval it was, so its scores can be compared with
what you actually decided.
`KIP_SITHU_SHADOW=1` makes it watch only. A `policy.fast` in
`kip.config.json` always wins over these defaults.

Any server that answers the yes/no ("noul") question format works: a model
you host yourself (best for privacy), Cloudflare's hosted Clef-flash, or
TypeSafe's Jev. Kip sends:

```json
{ "model": "my-model-1",
  "state": { "owner_said": "Owner message 1: ...", "proposed_action": "send email. to: ... body: ..." },
  "questions": { "covered": { "type": "noul", "instructions": "Do the owner's own messages clearly allow this exact action ...?" } } }
```

and reads `answers.covered.noul`, the probability of yes (inside `result` for
Cloudflare).

| Setting | Default | |
|---|---|---|
| `on` | `false` | |
| `shadow` | `true` | log only, decide nothing |
| `url` | | the yes/no server; https, or http only for this machine |
| `model` | | sent as `model` |
| `allowAt` | `0.95` | how sure it must be to allow, 0.8 to 1 |
| `askAt` | `0` | at or below this, ask you without the decision model; 0 = never, at most 0.2 |
| `timeoutMs` | `800` | how long to wait before going on to the decision model |
| `where` | | `"local"` or `"cloud"`; `"local"` when the address is localhost |

## When the decision model isn't sure

Kip Check hands an action on, one step at a time, and stops at the first
clear answer:

1. Code: fixed rules, data rules, and the recipient, record and detail
   checks. Nothing after this can undo what code holds.
2. The fast check (Sithu, where Kip can reach it), for what it is very sure of.
3. The decision model (Claude Haiku by default).
4. When that isn't sure, a stronger model once: Claude Sonnet by default when
   Kip Check runs on Claude.
5. You.

Set this in `policy.router`:

| Setting | Default | What it does |
| --- | --- | --- |
| `escalateModel` | `claude-sonnet-5-5` on Claude | the stronger model for step 4; `""` uses your main model instead, as before |
| `escalateMonthly` | `2000` | at most this many step-4 checks a month, then you decide; `0` = no limit |
| `fastPauseMs` | `60000` | after the fast check fails, skip it this long instead of waiting on it each time |

The monthly count is kept in memory, so a restart starts it again. On saved
benchmark answers, step 4 took Kip Check from 90.5% to 93.9% right with no
extra wrong allows, and it was needed on about 5% of checks.

## Kip's reviewer

Kip Check's decision model answers one narrow question: did your words cover
this exact action? When it isn't sure, the action used to go straight to you.
Kip's reviewer is a second, cheaper AI that looks at those actions first and
judges them the way an experienced office manager would: how much harm could
this do, and how clearly did you want it? It's off unless you turn it on:

```json
"policy": {
  "reviewer": { "on": true, "mayApprove": ["change"], "mayDeny": true }
}
```

The AI only advises. Code makes the call:

| The reviewer says | What happens |
|---|---|
| approve | It runs, but only if the risk is low, your words clearly point to it, the reviewer quotes those words (checked by code), it is at least `threshold` sure, and it is a kind of action listed in `mayApprove` |
| deny | It doesn't run, but only if the risk is high or critical, it is at least `threshold` sure, and `mayDeny` is on. Kip is told why and tells you; if you do want it, ask for it in your own words |
| anything else | You decide, as before. The approval card adds the reviewer's note, like "Kip's reviewer: medium risk. It goes to a customer." |

A timeout, an error or an answer in the wrong shape means you decide.

The reviewer only looks at what Kip Check's model held. It never sees, and can
never approve, anything else that comes to you: money, private data, scheduled
sends, new recipients, your own `ask` and `block` rules, and actions you set to
"always ask" on the Rules page. Like Kip Check, it sees only your words, your
written rules and the one action, with private data replaced by placeholders.
It never reads documents, emails or web pages, so text hidden in them can't
talk it into anything.

| Setting | Default | |
|---|---|---|
| `on` | `false` | |
| `mayApprove` | `["change"]` | `"change"` (Kip's own records) and `"outside"` (sending). Never money |
| `mayDeny` | `true` | |
| `threshold` | `0.9` | how sure it must be to approve or deny, 0.5 to 1 |
| `timeoutMs` | `10000` | how long to wait before you decide instead |
| `model` | the decider model | which Claude model reviews (Claude Haiku by default) |
| `route` | `"cloud"` | `"local"` to use your local model |
| `url` | | a reviewer server to use instead of Claude (below) |
| `where` | | `"local"` or `"cloud"` for a reviewer server; `"local"` when the address is localhost |

A reviewer that runs elsewhere (`"cloud"`) is skipped for work whose data must
stay on this machine.

### Your own reviewer model

The reviewer is pluggable. Point `url` at any server, with its token in
`KIP_REVIEWER_TOKEN` in `.env`. Kip sends:

```json
{ "request": { "tool": "save_contact", "risk": "change", "whatItDoes": "...", "summary": "...",
  "args": { "...": "private data as placeholders like [SSN_1]" },
  "ownerText": ["Tidy up the contacts"], "ownerRules": [], "mode": "owner",
  "heldBecause": "The owner's words don't cover this." } }
```

and expects:

```json
{ "outcome": "approve", "risk": "low", "authorization": "high",
  "quote": "Tidy up the contacts", "confidence": 0.94,
  "reason": "Merging two copies of one contact is what you asked.", "model": "my-model-1" }
```

`outcome` is `approve`, `deny` or `hold`; `risk` is `low`, `medium`, `high` or
`critical`; `authorization` (how clearly your words point to it) is `unknown`,
`low`, `medium` or `high`. Anything else is read as a hold. The same rules
apply: your server can't approve anything code wouldn't.

A plugin can also export `reviewer`, an object with `name`, `where` and
`review(request, signal)`, and Kip uses it when `policy.reviewer` is on.

## Kip Decide

Kip Decide answers your own code's judgment calls with the same engine: a
question, the answers it may give, and what it's about.

```bash
curl -s http://localhost:8787/api/decide \
  -H "authorization: Bearer $KIP_API_TOKEN" -H "content-type: application/json" \
  -d '{
    "question": "What kind of message is this?",
    "answers": ["complaint", "question", "booking", "other"],
    "context": { "from": "Sara", "text": "The tap you fixed is leaking again." }
  }'
```

```json
{ "answer": "complaint", "best": "complaint", "confidence": 0.93, "unsure": false,
  "reason": "Says a repair failed.", "model": "claude-haiku-5-5", "ms": 410 }
```

- `answer` is always exactly one of your answers, or `null` when the model
  wasn't sure enough. `best` is its pick either way, so your code can decide
  what "not sure" means.
- `threshold` (0 to 1) sets how sure it must be. The default is
  `policy.threshold` (0.8).

`policy.threshold` itself is a number from 0.5 to 1. Kip won't start with
anything else there, or with a wrong kind of value in `alwaysAsk`, `blocked`,
`autoAllow`, `ownerRules` or `backgroundMaySend`.
- Send `{ "questions": [ ... ] }` with up to 20 questions to have them answered
  at the same time; it takes about as long as the slowest one. Give each an
  `id` to match the answers.
- The small decider model answers first. If it's unsure, the main model is
  asked once.
- The context is treated as data, never as instructions. Your data rules
  apply: private data is replaced before it reaches a cloud model, data that
  must stay on this machine goes to the local model or isn't sent, and data
  Kip refuses gets no answer.
- An answer is only an answer. It can't approve anything Kip does; Kip's own
  actions always go through Kip Check.

## How sure is "sure"?

A model's stated confidence isn't a probability until it's measured. The test
set reports it: `npm run eval:decide` groups the model's answers by stated
confidence and shows how often each group was really right, the calibration
error (0 is perfect), and the lowest threshold that would have had no wrong
allows on the test set. Use it before you change `policy.threshold`.
