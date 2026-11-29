# Your own rules, and Kip Decide

Kip Check decides, for every action Kip wants to take, whether it runs, waits
for a person, or is refused. Most of that is code: fixed rules, then the
recipient check, and only then a small decision model. This page covers two
things you can add yourself:

- **Logic rules**: if-then rules in `kip.config.json` that code works out
  exactly, before any AI is asked.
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
4. The recipient check: every email address, phone number and web address an
   action goes to must be named by you or be a saved contact.
5. Your `allow` rules. One that is surely true allows without asking the model.
6. The decision model (Claude Haiku by default, then the main model once if
   it's unsure, then a person).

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

An `arg` test takes one comparison: `is`, `in` (a list), `contains`,
`startsWith`, `endsWith`, `matches` (a pattern), `over`, `under`, `atLeast`,
`atMost`, or `present` (true or false). Text comparisons ignore case. Numbers
are read from text like `"$1,250.00"`; anything else is "can't tell". Use dots
for nested arguments (`"values.status"`, `"lines.0.amount"`) and `*` for every
item of a list (`"items.*.unit_price"`). When an argument is a list (several
recipients, every line's price), every item must pass, so "any line over
$2,000" is written `{ "not": { "arg": "items.*.unit_price", "atMost": 2000 } }`.

Start each rule with a `tool` or `risk` test so it only applies where you mean
it to. Kip won't start if a rule has a mistake, and the error says where.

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
