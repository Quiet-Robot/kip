# Apprentice mode

Apprentice mode lets Kip learn a business before it does anything for it.
For a week or two, Kip only looks things up, works things out and writes
drafts in its own Outbox. Everything else it would have done (a change to your
records, a message, a payment, a draft in your real mailbox) is refused and
noted instead. Each day you answer a few one-tap
questions about what it noted. Then Kip suggests a starter setup, and you
approve what you want, one item at a time, before it goes live.

## Turn it on

In `kip.config.json`:

```json
{ "apprentice": true }
```

or put `KIP_APPRENTICE=1` in `.env`. Restart Kip. The settings, if you want
to change them:

```json
{
  "apprentice": {
    "judge": "full",
    "questionsPerDay": 3,
    "runs": ["read", "compute"]
  }
}
```

| Setting | What it does | Default |
| --- | --- | --- |
| `judge` | How Kip works out what it would have done. `"full"` runs the whole Kip Check on the side, the decision model included (a small AI cost per noted action). `"code"` asks no AI and notes only what the policy engine would decide. | `"full"` |
| `questionsPerDay` | Questions on the Apprentice page each day, 1 to 20. | `3` |
| `runs` | What may still run. Only `"read"` and `"compute"` are accepted. | both |
| `internalDrafts` | Kip still writes email drafts in its own Outbox, so you can read what it would have said. They can't be sent while Kip is an apprentice. `false` refuses them too. | `true` |

Give Kip read-only access to your systems while it watches: read-only
accounts or API keys where the service offers them. Apprentice mode refuses
every action that isn't a read, but read-only access means there is nothing
to refuse in the first place.

## What happens while Kip watches

* **Lookups and calculations run as usual.** Kip searches your documents, reads
  email and spreadsheets, and does the math, so it learns how the business works.
* **Email drafts stay in Kip's Outbox.** You can read what Kip would have
  written, but a draft can't be sent until apprentice mode is off. A draft
  through a plugin, which could land in your real mailbox, is refused.
* **Everything else is refused first.** The refusal is the very first rule of
  the policy engine, before your own allow rules, the actions you trust to run on
  their own, any AI model or any person. No approval card is shown, so nothing
  can be approved past it. Cards that were waiting before you turned it on can
  be declined, but not approved, and Outbox drafts can't be sent.
* **Kip still works out what it would have done.** Would it have done it on its
  own, asked you, or refused, and why. That goes in the apprentice log, in Kip's
  own database on your machine.
* **The AI is told** the action was noted, not done, so it carries on with the
  rest of the work, and its summary says what it would have done.

## Daily questions

The **Apprentice** page (and a line on the home page) shows today's questions,
money first. Every question has the same three answers, worded to fit:

| Kip would have | You can say |
| --- | --- |
| Done it on its own | Fine on its own · Ask me first · Never do this |
| Asked you | Just do it next time · Keep asking me · Never do this |
| Refused it | Should have just done it · Should have asked me · Right, refuse it |
| A payment | Yes, a payment I'd make · I'd want to check it first · Never pay this |

You can add a short note for Kip with any answer, and answer anything in the
full log below the questions.

## The starter setup

Kip works out its suggestions from the log and your answers, in code, without
AI. Nothing changes until you press **Approve** on an item.

| Suggestion | Comes from | Approving it |
| --- | --- | --- |
| Turn off an action, or always ask before it | You said "never", or "ask me first" | Saves it on the Rules page |
| Known payees, payees to refuse, a payment ceiling | Your answers on payments | Shows the rule to add to `policy.logic` (see [RULES.md](RULES.md)) |
| Let Kip make a change when you ask for it | You OK'd it every time, at least twice | Shows the rule to add to `policy.logic` |
| Save a contact | People you were happy for Kip to write to | Saves them as contacts |
| Remember a fact | What Kip tried to remember, and your notes | Saves it in Notes |
| A ready-made job | The same work on 3 or more days | Describes it |
| Documents to index | Files read 2 or more times through a plugin | Names them, to copy into the documents folder |
| A plugin | Actions Kip reached for and doesn't have | Names the free plugin that has them |

Payments always ask a person, whatever the suggestions say. They only add
limits around payments, never take the question away.

## Go live

Approve what you want, then set `"apprentice": false` (or remove it, and
`KIP_APPRENTICE` from `.env`) and restart Kip. Going live takes a change on the
machine Kip runs on, not a button in the web app, on purpose. The log and your
answers stay on the Apprentice page.

## Your data

The apprentice log stays in Kip's database on your machine. It is never sent
to Quiet Robot, including when decision sharing ([SHARING.md](SHARING.md)) is on.

## For developers

The same as JSON, behind the API token:

* `GET /api/apprentice`: on or off, settings, counts and today's questions.
* `GET /api/apprentice/log?limit=200`: everything noted, newest first.
* `POST /api/apprentice/answer` with `{ "id": "...", "answer": "auto" | "ask" | "never", "note"?: "...", "by"?: "..." }`.
* `GET /api/apprentice/report`: the suggestions with their status.

The code is in `packages/core/src/apprentice.ts`; the refusal itself is
`Checker.apprenticeBlock` in `checker.ts`.
