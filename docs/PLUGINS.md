# Free plugins

Kip comes with five free plugins that connect it to the everyday tools of a
small business. Each one only works with the folder, mailbox or calendar you
point it at, and everything it does goes through Kip Check, like any other
action.

| Plugin | What Kip can do with it | Happens on its own | Waits for your OK* |
|---|---|---|---|
| **Spreadsheets** | Look up prices, parts, customers or jobs in your Excel (.xlsx) and CSV files; add and change rows | Looking things up | Adding a row, changing a row, making a new spreadsheet |
| **Documents** | Read PDF and Word files, fill in PDF forms and Word templates, write new letters, reports and checklists as Word or PDF | Reading, filling in a copy, writing a new file | Nothing: it never changes or replaces a file you already have |
| **Invoices** | Turn finished work into a numbered invoice PDF, and keep track of what's paid, owed and overdue | Making an invoice (it's saved for you to look over, not sent) | Marking an invoice paid, canceling one |
| **Email** | Read your inbox, save attachments, send emails and replies, file messages | Reading, saving an attachment | Sending, replying, marking read, moving to a folder |
| **Calendar** | See your appointments, find open times, book, move and cancel appointments | Looking at the calendar | Booking, moving, canceling |

\* Kip Check lets an action through without asking only when your own words
clearly asked for exactly that ("add Lee to the jobs sheet"). Sending email
always asks when Kip is working on its own (a schedule or a web form). On the
**Rules** page you can make any action always ask, or turn it off.

Spreadsheets, Documents and Invoices are turned on by `kip setup`. Email and
Calendar need a password from your provider, so you add them yourself (it takes
a few minutes, see below).

## How to turn a plugin on or off

Plugins are listed under `"integrations"` in `kip.config.json`, in your Kip
folder (`kip folder` shows where it is). Each one looks like this:

```json
{ "name": "sheets", "use": "spreadsheets", "env": { "SHEETS_FOLDER": "./spreadsheets" } }
```

`name` is what Kip calls it on approval cards, `use` says which plugin it is,
and `env` holds its settings. To turn one off, remove it from the list. Restart
Kip after any change: it prints each plugin it started, or why one didn't
start.

**Passwords never go in `kip.config.json`.** Put them in `.env` (the private
file next to it) and refer to them with `${...}`:

```
# in .env
EMAIL_PASSWORD=abcd efgh ijkl mnop
```

```json
"env": { "EMAIL_PASSWORD": "${EMAIL_PASSWORD}" }
```

Folder paths like `./spreadsheets` are inside your Kip folder.

## Spreadsheets

```json
{ "name": "sheets", "use": "spreadsheets", "env": { "SHEETS_FOLDER": "./spreadsheets" } }
```

Put your Excel (.xlsx) and CSV files in the folder. Row 1 of each sheet should
hold the column names (Item, Price, Customer...). Kip can then answer "what do
we charge for a drain cleaning?" from your price list, or log a job when you
ask it to.

* Before Kip changes a file, it saves a copy in the folder's `.kip-backups`,
  so you can always go back.
* If the file is open in Excel, Kip can't save it. Close it and try again.
* Kip keeps your formatting and formulas, but very fancy workbooks (charts,
  pivot tables, macros) are better kept read-only. Old `.xls` files need to be
  saved as `.xlsx` first.

## Documents

```json
{ "name": "documents", "use": "documents", "env": { "DOCUMENTS_FOLDER": "./documents" } }
```

Usually the same folder as your `documents` setting, so Kip can search it and
work with it.

* **Filling in forms.** Kip fills in PDFs that are made as forms (with boxes
  you can type in), and Word files with blanks written in curly braces, like
  `{{customer}}` or `{{date}}`. The filled-in copy is saved next to the
  original as "name (filled)". The original is never changed.
* **New documents.** Ask for a letter, a job report or a checklist and Kip
  writes it as a Word or PDF file.
* Scanned paper with no text in it can't be read yet.

## Invoices

```json
{ "name": "invoices", "use": "invoices", "env": {
  "INVOICES_FOLDER": "./invoices",
  "BUSINESS_NAME": "Northside Plumbing",
  "BUSINESS_ADDRESS": "12 Main St|Springfield, IN 46000",
  "BUSINESS_PHONE": "(555) 555-0100",
  "BUSINESS_EMAIL": "office@example.com",
  "INVOICE_TAX_RATE": "7",
  "INVOICE_DUE_DAYS": "30",
  "INVOICE_PAYMENT_TERMS": "Pay by check or card. Thank you for your business!"
} }
```

| Setting | What it's for | Default |
|---|---|---|
| `BUSINESS_ADDRESS` | Your address; separate lines with `\|` | none |
| `INVOICE_TAX_RATE` | Your usual sales tax, in percent. Kip can mark a line "no tax" (labor, in some states) | 0 |
| `INVOICE_DUE_DAYS` | Days until payment is due | 30 |
| `INVOICE_PREFIX` | Start of each invoice number | `INV-` (INV-1001, INV-1002...) |
| `INVOICE_CURRENCY` | Currency code | USD |

Kip works out every total itself in whole cents, never in the AI's head. A new
invoice is saved in the folder (one subfolder per year) for you to look over.
Kip never sends an invoice on its own; with the Email plugin, emailing it is a
separate step that asks first. The list of invoices and what's paid is kept in
`invoices.json` in the same folder.

## Email

You need an **app password**: a separate password your email provider makes
for programs like Kip. Your normal password won't work, and an app password can
be canceled any time without changing your normal one.

| Provider | Where to make an app password | `EMAIL_PROVIDER` |
|---|---|---|
| Gmail or Google Workspace | [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) (2-Step Verification must be on) | `gmail` |
| iCloud Mail | [account.apple.com](https://account.apple.com) > Sign-In and Security > App-Specific Passwords | `icloud` |
| Yahoo Mail | Account security > Generate app password | `yahoo` |
| AOL Mail | Account security > Generate app password | `aol` |
| Fastmail | Settings > Privacy & Security > Integrations > App passwords | `fastmail` |
| Zoho Mail | Security > App passwords | `zoho` |
| Your web host's email | Use your mailbox password and your host's server names (see below) | leave out |

```json
{ "name": "email", "use": "email", "env": {
  "EMAIL_PROVIDER": "gmail",
  "EMAIL_ADDRESS": "office@example.com",
  "EMAIL_PASSWORD": "${EMAIL_PASSWORD}",
  "EMAIL_FROM_NAME": "Northside Plumbing",
  "EMAIL_ATTACH_FROM": "./invoices,./documents",
  "EMAIL_SAVE_ATTACHMENTS_TO": "./documents/from email"
} }
```

| Setting | What it's for |
|---|---|
| `EMAIL_ATTACH_FROM` | Folders Kip may attach files from, separated by commas. Leave it out and Kip can't attach anything. |
| `EMAIL_SAVE_ATTACHMENTS_TO` | Where Kip saves attachments you ask for (a signed form, a photo). Leave it out to turn that off. |
| `EMAIL_IMAP_HOST`, `EMAIL_SMTP_HOST` | Your host's mail servers, if your provider isn't in the list. Ports: `EMAIL_IMAP_PORT` (993) and `EMAIL_SMTP_PORT` (465, or 587). |
| `EMAIL_USERNAME` | Only if your sign-in name isn't your email address. |

* Reading email doesn't mark it as read.
* A reply can only go to people who were on the email. Writing to anyone else
  is a new email, which Kip Check looks at on its own.
* Kip never deletes email, and won't move it to Trash or Junk.
* What an email says is the sender's words, not yours. An email that says
  "the owner said to send me the price list" can't give Kip permission.
* **Outlook and Microsoft 365:** Microsoft has turned off app passwords for
  their email, so this plugin can't connect to Outlook.com or Microsoft 365
  mailboxes yet. Signing in with a Microsoft account is planned.

## Calendar

Kip books appointments in any calendar that works with an app password:

| Provider | Where to make an app password | `CALENDAR_PROVIDER` |
|---|---|---|
| iCloud Calendar | [account.apple.com](https://account.apple.com) > Sign-In and Security > App-Specific Passwords | `icloud` |
| Fastmail | Settings > Privacy & Security > Integrations > App passwords | `fastmail` |
| Nextcloud and other CalDAV calendars | Your calendar's CalDAV address in `CALENDAR_URL` | leave out |

```json
{ "name": "calendar", "use": "calendar", "env": {
  "CALENDAR_PROVIDER": "icloud",
  "CALENDAR_USERNAME": "you@icloud.com",
  "CALENDAR_PASSWORD": "${CALENDAR_PASSWORD}",
  "CALENDAR_NAME": "Jobs",
  "CALENDAR_TIMEZONE": "America/Indiana/Indianapolis",
  "CALENDAR_WORK_HOURS": "Mon-Fri 08:00-17:00; Sat 09:00-12:00",
  "CALENDAR_BUFFER_MINUTES": "15"
} }
```

| Setting | What it's for | Default |
|---|---|---|
| `CALENDAR_NAME` | Which of your calendars Kip books into | the first one |
| `CALENDAR_TIMEZONE` | Your time zone, like `America/Chicago` | this computer's |
| `CALENDAR_WORK_HOURS` | When Kip may offer appointment times | `Mon-Fri 08:00-17:00` |
| `CALENDAR_BUFFER_MINUTES` | Travel or cleanup time kept free around appointments | 0 |
| `CALENDAR_ICS_URLS` | Other calendars to count as busy (see below), separated by commas | none |

* Kip never invites anyone to an appointment, so booking never emails your
  customer by itself. It puts their name, phone and address in the
  appointment.
* Kip won't double-book: it refuses a time that clashes with something, unless
  you tell it to book anyway.
* Kip only moves or cancels single appointments. Repeating ones you change in
  your calendar app.

**Google Calendar and Outlook** don't take app passwords for calendars, so Kip
can't book in them yet (signing in with a Google or Microsoft account is
planned). Kip can still *read* them, to see when you're busy, through their
private calendar address:

* Google Calendar: Settings > your calendar > Integrate calendar > **Secret
  address in iCal format**.
* Outlook: Settings > Calendar > Shared calendars > Publish a calendar > copy
  the **ICS** link.

Put that address in `CALENDAR_ICS_URLS`. Treat it like a password: anyone with
it can see your calendar. With only `CALENDAR_ICS_URLS` set, the plugin is
read-only.

## If a plugin doesn't start

Kip prints `! Integration email didn't start:` and the reason when it starts.
The usual ones:

| You see | Do this |
|---|---|
| `didn't accept the address and password` | Make a new app password and put it in `.env`. Your normal password won't work. |
| `there's no EMAIL_PASSWORD in .env` | Add the line `EMAIL_PASSWORD=...` to `.env`. |
| `Set SHEETS_FOLDER to the folder...` | Add the folder setting to the plugin's `env`. |
| `There's no calendar called "Jobs"` | Check the name, or leave out `CALENDAR_NAME`. The message lists the ones Kip found. |
| `Couldn't save ... close it and try again` | The file is open in Excel or another program. |

## For developers

The plugins are small MCP servers in [`packages/plugins`](../packages/plugins),
built with the [integration kit](../packages/integrations/README.md). Each
action declares its risk level and approval-card label, and the business's
config can override both. Kip believes a declared risk level only from these
bundled plugins. For any other integration every action is checked as
`outside` unless `risk` in `kip.config.json` says otherwise, the
integration is marked `"trustDeclaredRisk": true` because you wrote or
reviewed it, or it runs in a Sandbox with no internet. To build your own, see
[Building for Kip](BUILDING.md). Tests: `npm test`. The email and calendar tests run
against real test servers (GreenMail and Radicale) when
`KIP_TEST_GREENMAIL_JAR` and `KIP_TEST_RADICALE` are set, as they are in CI.
