# Kip's free plugins

Five small MCP servers that come with Kip. The owner's guide is
[docs/PLUGINS.md](../../docs/PLUGINS.md); this page is for developers.

| File | Plugin | Actions |
|---|---|---|
| `src/spreadsheets.ts` | Excel and CSV | `list_spreadsheets`, `read_spreadsheet`, `find_rows` (read); `add_row`, `update_row`, `create_spreadsheet` (change) |
| `src/documents.ts` | PDF and Word | `list_files`, `read_file`, `list_form_fields` (read); `fill_form`, `create_document` (draft: always a new file) |
| `src/invoices.ts` | Invoice PDFs and a paid/owed list | `list_invoices` (read); `make_invoice` (draft); `mark_invoice_paid`, `cancel_invoice` (change) |
| `src/email.ts` | IMAP and SMTP | `list_email_folders`, `list_emails`, `read_email` (read); `save_attachment` (draft); `mark_email`, `move_email` (change); `send_email`, `reply` (outside) |
| `src/calendar.ts` | CalDAV, plus read-only iCal links | `list_appointments`, `find_open_times` (read); `book_appointment`, `move_appointment`, `cancel_appointment` (change) |

Kip starts one with `"use": "<name>"` in an integration entry, using its own
Node.js and tsx, so it works the same from a checkout, the installers and
Docker. Each action declares its risk level and approval-card label through
the [integration kit](../integrations/README.md); the business's config can
override both.

## Rules every plugin follows

* **One place only.** File plugins resolve every path inside their folder and
  refuse `..`, absolute paths and links that lead out (`src/lib/files.ts`).
* **Never lose the owner's data.** Spreadsheets back a file up before changing
  it. Documents and invoices only ever write new files. Email never deletes.
  Calendar only changes single (not repeating) appointments, and the title
  passed in must match, so the approval card names what really changes.
* **Outside content is marked.** Email text comes wrapped in a note that it is
  the sender's words. Kip Check never sees it either way.
* **No side doors.** Booking adds no guests, so the calendar server sends no
  invitations. A reply can only go to people on the original email. CSV cells
  that would run as formulas in Excel are written as text.
* **Math in code.** Invoice totals are worked out in whole cents.
* **Plain errors.** Every error is a sentence the owner can act on.

## Tests

`npm test` from the repository root. `test/approvals.test.ts` runs plugins
inside a real Kip with a scripted model. The email and calendar tests need test
servers and are skipped without them:

```bash
# GreenMail (mail): https://greenmail-mail-test.github.io
KIP_TEST_GREENMAIL_JAR=/path/to/greenmail-standalone-2.1.3.jar
# Radicale (calendar): python3 -m venv .radicale && .radicale/bin/pip install radicale
KIP_TEST_RADICALE=.radicale/bin/python
```

CI sets both.
