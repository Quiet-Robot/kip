# plugins/src/lib

## Overview
Helpers the five plugin servers share: CSV text handling, the file-path guard for plugins that use folders, a small PDF layout writer, and time-zone arithmetic. No file here starts a server or touches the network.

## Interface
- `[csv.ts:parseCsv] (text) => string[][]`: parses CSV into rows of raw strings, with no type coercion.
- `[csv.ts:neutralize] (value) => string`: adds `'` in front of a cell a spreadsheet would run as a formula.
- `[csv.ts:toCsv] (rows) => string`: writes CSV with CRLF line endings, quoting cells only where needed.
- `[files.ts:folderFromEnv] (name, what) => string`: reads the folder path from env var `name`, creates the folder, and returns its realpath.
- `[files.ts:ensureFolder] (value) => string`: creates the folder recursively and returns its realpath.
- `[files.ts:safePath] (root, given) => string`: resolves a path the model gave and throws if it falls outside `root`.
- `[files.ts:shown] (root, p) => string`: gives `p` relative to `root`, with `/` separators.
- `[files.ts:listFiles] (root, exts, limit = 500) => string[]`: walks the folder recursively in sorted order and keeps files with matching extensions.
- `[files.ts:backup] (root, p) => string | null`: copies `p` into `<root>/.kip-backups` under a timestamped name.
- `[files.ts:plainWriteError] (err, file) => Error`: turns `EBUSY`/`EPERM`/`EACCES` into an "open in another program" message.
- `[layout.ts:Block]`: `heading` (level 1-3) | `paragraph` | `bullet` (optionally `numbered`) | `table`.
- `[layout.ts:parseBlocks] (src) => Block[]`: parses markdown-like text (`#`, `-`/`*`/`•`, `1.`/`1)`, `|table|`) into blocks.
- `[layout.ts:runs] (text) => {text, bold}[]`: splits text on `**bold**` markers.
- `[layout.ts:PdfWriter]`: a US Letter PDF writer that adds pages as content grows. Members: `static async create(title?) => Promise<PdfWriter>`, `inner`, `newPage`, `room`, `wrap`, `text`, `at`, `rule`, `table`, `blocks`, `save() => Promise<Uint8Array>`.
- `[time.ts:offsetMinutes] (at, tz)`, `[time.ts:parseLocal] (s, tz) => Date`, `[time.ts:localParts] (at, tz) => {date, minutes, weekday}`, `[time.ts:formatLocal] (at, tz, withDate = true)`, `[time.ts:plainLocal] (at, tz) => "YYYY-MM-DD HH:MM"`.
- `[time.ts:parseHours] (spec) => [start, end][][]`: turns `"Mon-Fri 08:00-17:00; Sat 09:00-12:00"` into seven per-weekday lists of minute ranges (index 0 is Sunday).

## Invariants
- `[files.ts:safePath]` throws on an empty path, an absolute path, a drive-letter path, or any path that resolves outside `root`. It then walks up to the nearest path that exists and checks that its realpath is still inside `root`, so a symlink cannot lead out. This check assumes `root` is already a realpath, which is what `[files.ts:ensureFolder]` returns.
- `[files.ts:folderFromEnv]` throws `Set <name> to the folder with your <what>.` when the env var is unset or empty.
- `[files.ts:listFiles]` skips names that start with `.` (this hides `.kip-backups`) or `~$` (Office lock files), and stops at `limit`. It runs no symlink-containment check of its own.
- `[files.ts:backup]` returns `null` and does nothing when the file is missing.
- `[csv.ts:parseCsv]` removes one leading BOM, never coerces values (`02134` comes back unchanged), and adds no empty row for a trailing newline.
- `[csv.ts:neutralize]` prefixes values starting with `= + @`, TAB or CR, or with `-` followed by something other than a digit or `.`, so negative numbers stay as they are. `[csv.ts:toCsv]` does not call it; callers have to.
- `[layout.ts:encodable]` swaps typographic characters for ASCII and writes `?` for any character the font cannot encode, rather than throwing. `[layout.ts:PdfWriter.room]` keeps content above the bottom margin.
- `[time.ts:parseLocal]` accepts only `YYYY-MM-DD[ H:MM]` (a one- or two-digit hour, after a space or `T`) and otherwise throws `Write times like "2026-12-02 09:30"...`. It computes the zone offset twice so times near a daylight saving change resolve correctly. Month, day and hour ranges are not checked.
- `[time.ts:parseHours]` splits parts on `;` or `,`, and throws on a part it cannot parse or an unknown day. Day ranges may wrap around the week (for example `Sat-Mon`).

## Side Effects
- `[files.ts:folderFromEnv]` reads `process.env`. `[files.ts:ensureFolder]` runs `mkdirSync` (recursive) and `realpathSync`.
- `[files.ts:safePath]`, `[files.ts:listFiles]`: filesystem reads only.
- `[files.ts:backup]`: reads the clock (`new Date()`), creates `<root>/.kip-backups`, and runs `copyFileSync`.
- `[layout.ts:PdfWriter]` builds the PDF in memory with pdf-lib. `save()` resolves to the bytes and writes nothing to disk.
- Pure: `[csv.ts:*]`, `[layout.ts:parseBlocks]`, `[layout.ts:runs]`, `[time.ts:*]`. The time functions take the moment and the zone as arguments and never read the clock.

## Verification
- Run: `npm test` (from the repository root)
