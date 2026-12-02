# plugins/src

## Overview
Five MCP servers bundled with Kip, one per file. None of them exports anything. Each file runs `await defineIntegration({ name, actions: [...] }).serveStdio()` from `@quietrobot/kip-integrations` at the top level, and each action declares its zod input and either `readOnly` or a `risk` level. Actions that are not read-only also carry an approval-card `label`. Kip launches a server by name through `[packages/core/src/integrations.ts:bundledPluginCommand]`, which runs `packages/plugins/src/<use>.ts` under Node with tsx and talks to it over stdio.

## Interface
- `./lib/EGM.md`: shared helpers (CSV, path guard, PDF layout, time zones). See [lib](./lib/EGM.md).
- `[calendar.ts]` server `calendar`:
  - Read: `list_appointments` (`from?`, `to?`) and `find_open_times` (`minutes` 5-720, `from?`, `days?` 1-60, `count?` 1-30).
  - Change: `book_appointment` (`title`, `start`, `minutes`, `location?`, `notes?`, `allow_overlap?`), `move_appointment` (`id`, `title`, `new_start`, `minutes?`, `allow_overlap?`), and `cancel_appointment` (`id`, `title`; `destructive`).
  - Env: `CALENDAR_TIMEZONE`, `CALENDAR_WORK_HOURS` (default `Mon-Fri 08:00-17:00`), `CALENDAR_BUFFER_MINUTES`, `CALENDAR_PROVIDER` (`icloud` or `fastmail`), `CALENDAR_URL`, `CALENDAR_ICS_URLS`, `CALENDAR_USERNAME`, `CALENDAR_PASSWORD`, `CALENDAR_NAME`.
- `[documents.ts]` server `documents`:
  - Read: `list_files` (`folder?`), `read_file` (`file`, `start?`; 30,000 characters per page, `[documents.ts:PAGE]`), and `list_form_fields` (`file`).
  - Draft: `fill_form` (`file`, `values`, `save_as?`, `flatten?`) and `create_document` (`file` ending `.docx` or `.pdf`, `title?`, `content` up to 100,000 characters).
  - Env: `DOCUMENTS_FOLDER`.
- `[email.ts]` server `email`:
  - Read: `list_email_folders`, `list_emails` (`folder?`, `unread_only?`, `days?`, `from?`, `subject?`, `text?`, `limit?` 1-50), and `read_email` (`uid`, `folder?`).
  - Draft: `save_attachment` (`uid`, `filename`, `folder?`).
  - Change: `mark_email` (`uid`, `as` read or unread, `folder?`) and `move_email` (`uid`, `to_folder`, `folder?`).
  - Outside: `send_email` (`to`, `cc?`, `subject`, `body`, `attachments?` up to 10) and `reply` (`uid`, `folder?`, `to`, `body`, `attachments?`).
  - Env: `EMAIL_ADDRESS`, `EMAIL_PASSWORD`, `EMAIL_PROVIDER` (`gmail`, `icloud`, `yahoo`, `aol`, `fastmail` or `zoho`), `EMAIL_IMAP_HOST`, `EMAIL_SMTP_HOST`, `EMAIL_IMAP_PORT`, `EMAIL_SMTP_PORT`, `EMAIL_USERNAME`, `EMAIL_FROM_NAME`, `EMAIL_INSECURE_LOCAL`, `EMAIL_ATTACH_FROM`, `EMAIL_SAVE_ATTACHMENTS_TO`.
- `[invoices.ts]` server `invoices`:
  - Read: `list_invoices` (`status?` unpaid, overdue, paid, canceled or all; `customer?`).
  - Draft: `make_invoice` (customer fields, `items` 1-100, `tax_rate?` 0-30, `discount?`, `job_reference?`, `notes?`, `date?`, `due_days?`).
  - Change: `mark_invoice_paid` (`number`, `paid_on?`, `how?`) and `cancel_invoice` (`number`).
  - The ledger status of an entry, `[invoices.ts:Entry.status]`, is `unpaid`, `paid` or `void`.
  - Env: `INVOICES_FOLDER`, `BUSINESS_NAME`, `BUSINESS_ADDRESS`, `BUSINESS_PHONE`, `BUSINESS_EMAIL`, `INVOICE_PAYMENT_TERMS`, `INVOICE_DUE_DAYS` (default 30), `INVOICE_TAX_RATE`, `INVOICE_PREFIX` (default `INV-`), `INVOICE_CURRENCY` (default `USD`).
- `[spreadsheets.ts]` server `spreadsheets`:
  - Read: `list_spreadsheets`, `read_spreadsheet` (`file`, `sheet?`, `start_row?`, `max_rows?` 1-200), and `find_rows` (`file`, `sheet?`, `text`, `column?`).
  - Change: `add_row` (`file`, `sheet?`, `values`), `update_row` (`file`, `sheet?`, `row`, `values`), and `create_spreadsheet` (`file`, `columns` 1-50).
  - Env: `SHEETS_FOLDER`.

## Invariants
- Configuration errors throw when the module loads, which ends the server:
  - `[calendar.ts]` throws on an invalid time zone, an unparseable `CALENDAR_WORK_HOURS`, an unknown provider without a URL, or when neither CalDAV nor ICS feeds are configured.
  - `[email.ts]` throws when the address or password is missing, the provider is unknown, or no host can be resolved.
  - `[lib/files.ts:folderFromEnv]` throws when a folder variable is missing.
- Every file path from the model goes through `[lib/files.ts:safePath]` against the plugin's folder (`[documents.ts]`, `[spreadsheets.ts:check]`, `[email.ts:attachmentFiles]`, `[email.ts:'save_attachment']`).
- Owner data is never overwritten:
  - `[documents.ts:fresh]` refuses to write to an existing file, and `[documents.ts:filledName]` picks a new `(filled N)` name.
  - `[spreadsheets.ts:'create_spreadsheet']` throws if the file already exists.
  - `[spreadsheets.ts:'add_row'/'update_row']` call `backup` before every change.
  - `[email.ts:'save_attachment']` adds a ` (n)` suffix to avoid a clash.
- Spreadsheet writes only touch what was asked for: `[spreadsheets.ts:place]` rejects unknown column names, CSV strings are passed through `neutralize`, and in xlsx files `update_row` writes only the named columns.
- The calendar never invites anyone: `[calendar.ts:newEvent]` writes no `ATTENDEE` or `ORGANIZER` line.
- `[calendar.ts:findObject]`: move and cancel require the passed `title` to appear in the event's SUMMARY, and refuse repeating events and objects with several VEVENTs.
- `[calendar.ts:bookable]` throws `This calendar is read-only` when only ICS feeds are configured.
- `[calendar.ts:'move_appointment']` refuses all-day events, and `[calendar.ts:'list_appointments']` refuses ranges longer than 366 days.
- `[calendar.ts:'book_appointment']` refuses a start more than 5 minutes in the past, and refuses a clash with padded busy time unless `allow_overlap` is set.
- Email never deletes:
  - `[email.ts:'move_email']` refuses folders whose `specialUse` is `\Trash` or `\Junk`.
  - `[email.ts:'reply']` sends only to people already on the original message.
  - `[email.ts:validList]` validates every address.
  - `[email.ts:attachmentFiles]` takes attachments only from `EMAIL_ATTACH_FROM` folders, at most 20 MB each.
- Email text is marked as outside content: `[email.ts:'read_email']` wraps the body in the `[email.ts:UNTRUSTED]` notice, truncates it at 20,000 characters, and does not set `\Seen`. `[email.ts:'reply']` does set `\Answered` and `\Seen` on the message it answers.
- TLS is off only when `[email.ts:PLAIN]` holds: `EMAIL_INSECURE_LOCAL=1` and both hosts are on localhost.
- `[invoices.ts:totals]` does all money arithmetic in integer cents, capping the discount at the subtotal.
- `[invoices.ts:nextNumber]` never reuses an invoice number, because voided entries stay in the ledger.
- `[invoices.ts:'mark_invoice_paid']` refuses `void` invoices, and `[invoices.ts:'cancel_invoice']` refuses `paid` ones.

## Side Effects
- Every server talks MCP over stdin and stdout (`serveStdio`).
- `[calendar.ts]` network:
  - CalDAV with Basic auth (tsdav) to `CALENDAR_URL` or the iCloud or Fastmail endpoint, to fetch, create, update and delete calendar objects.
  - `fetch` of each `CALENDAR_ICS_URLS` feed, with a 20 s timeout and a 5-minute in-memory cache.
  - It also reads the clock and calls `randomUUID`.
- `[email.ts]` network:
  - IMAP (imapflow) to list, search, fetch, change flags and move messages.
  - SMTP (nodemailer) to send. Unless `EMAIL_IMAP_HOST` ends in `gmail.com`, it also appends a copy to the Sent folder over IMAP.
  - Writes saved attachments to `EMAIL_SAVE_ATTACHMENTS_TO`.
  - At load, creates every `EMAIL_ATTACH_FROM` folder and `EMAIL_SAVE_ATTACHMENTS_TO` (recursive `mkdirSync` through `ensureFolder`).
- `[documents.ts]` reads files under `DOCUMENTS_FOLDER` and writes new `.pdf` and `.docx` files there.
- `[invoices.ts:save]` rewrites `INVOICES_FOLDER/invoices.json` atomically, through `.tmp` and `renameSync`. `[invoices.ts:'make_invoice']` writes `INVOICES_FOLDER/<YYYY>/<number> <customer>.pdf`. `make_invoice`, `mark_invoice_paid` and `list_invoices` read the clock through `today()`.
- `[spreadsheets.ts]` reads `.csv` and `.xlsx` files under `SHEETS_FOLDER` and overwrites them in place after a backup to `SHEETS_FOLDER/.kip-backups`. `create_spreadsheet` creates new `.csv`/`.xlsx` files and their parent folders.

## Verification
- Run: `npm test` (from the repository root). The email and calendar tests need `KIP_TEST_GREENMAIL_JAR` and `KIP_TEST_RADICALE`; without them those tests are skipped.
