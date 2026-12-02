# packages/plugins (`@quietrobot/kip-plugins`)

## Overview
Kip's free plugins: five small MCP servers for spreadsheets, documents, invoices, email and calendar. Kip starts one when an integration entry sets `"use": "<name>"` (`[packages/core/src/integrations.ts:bundledPluginCommand]`). This folder holds the manifest and the developer [README](./README.md). Dependencies (`package.json`): `@quietrobot/kip-integrations`, `docx`, `docxtemplater`, `exceljs`, `imapflow`, `mailparser`, `mammoth`, `node-ical`, `nodemailer`, `pdf-lib`, `pizzip`, `tsdav`, `unpdf`, `zod`. The servers live in `src/`; `test/` holds their tests.

## Subdirectories & Boundaries
- src: [./src/EGM.md](./src/EGM.md). One MCP server per file (`calendar`, `documents`, `email`, `invoices`, `spreadsheets`), served over stdio with `@quietrobot/kip-integrations`. File plugins stay inside their configured folder. Documents and spreadsheets write new files, or back a file up before changing it. Invoices rewrites its `invoices.json` ledger in place, through a temp file and a rename, with no backup. Calendar and email reach CalDAV, ICS feeds, IMAP and SMTP.
  - src/lib: [./src/lib/EGM.md](./src/lib/EGM.md). Shared pure helpers (CSV, PDF layout, time zones) and the `safePath` and `backup` file guards.
