# Sharing Kip Check decisions

Kip can send Quiet Robot a copy of each Kip Check decision, to help train a
better decision model. **It is off unless you turn it on.** Kip works the same
either way.

## What is sent

For each action Kip Check looks at, one record:

- your words that the action was checked against
- the action itself (for example the email Kip wanted to send)
- Kip Check's answer: allow, ask or block, which layer decided it, its reason,
  the words it quoted, how sure it was, the model and how long it took
- what happened next: it ran, it was blocked, or you approved, changed (which
  fields, not what you typed) or declined it
- the day, but not the time

Before a record is saved for sending, Kip replaces on your own machine:

| What | Becomes |
|---|---|
| Private data your [data rules](../README.md) find (Social Security, card and bank numbers, passwords, health record numbers, and any rules you added) | `[SSN_1]`, `[CARD_1]`, ... |
| Email addresses | `[EMAIL_1]`, ... |
| Phone numbers | `[PHONE_1]`, ... |
| Names and companies of your saved contacts, and names after a greeting or sign-off ("Hi Sara", "Thanks, Tom") | `[NAME_1]`, ... |
| Your business name | `[BUSINESS]` |

The same value gets the same placeholder within one record, so the record
still shows whether you named the person an action goes to. Names Kip doesn't
know about, like someone mentioned only in an email, are not caught. Leave
sharing off if your requests often carry details you don't want to share.

Nothing else is sent: no documents, notes, contacts, tool results, files, or
anything from your activity log.

## How it is sent

Records wait in Kip's own database and go out once a minute, at most 50 at a
time, over HTTPS to Quiet Robot's collection address with your sharing key.
That address only accepts new records. It can't read anything back from Kip,
and Kip never connects to Quiet Robot's database. If the address can't be
reached, records wait and are tried again. At most 5,000 wait; older ones are
dropped first. An action nobody answers in 14 days is sent as "no answer".

Quiet Robot checks every record again on arrival and throws away any that
still contain an email address or phone number. Records are kept for at most
180 days, then deleted.

## Turn it on

1. Sign in at quietrobot.ai, open **Account**, then **Share Kip decisions**, and
   create a sharing key. The page shows the address and the key.
2. Add both to `.env` in your Kip folder:

   ```
   KIP_SHARE_URL=https://...
   KIP_SHARE_TOKEN=qrs_...
   ```

3. Restart Kip. The **Rules** page now says sharing is on.

## Turn it off

Remove the two lines from `.env` and restart Kip. To stop records already
sent from counting, revoke the key on the same Account page; Kip then drops
anything still waiting instead of resending it.

Hosted Kip and the public "Try Kip live" demo have sharing on, and their pages say so.
