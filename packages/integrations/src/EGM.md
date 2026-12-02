# Integration kit source

## Overview

The two entry points of `@quietrobot/kip-integrations`. `index.ts` (export `.`) turns a list of declared actions into an MCP server that Kip connects to. `markdown.ts` (export `./markdown`) renders Kip's Markdown to safe HTML, a self-contained HTML email, and plain text.

## Interface

- `Risk`: `"read" | "draft" | "compute" | "change" | "outside" | "money"` [index.ts:Risk]
- `KIP_META = "quietrobot.com/kip"`: the `_meta` key that carries an action's suggested `risk` and `label` in its tool listing [index.ts:KIP_META]
- `Action<S extends ZodRawShape>`: `name`, `description`, `input` (a Zod raw shape), optional `readOnly`, `destructive`, `risk`, `label` (with `{arg}` placeholders), and `handler(args) => string | object` or a promise of one [index.ts:Action]
- `IntegrationSpec`: `{ name, version?, actions }` [index.ts:IntegrationSpec]
- `action(a)`: identity function that keeps an action's argument types when it is declared on its own [index.ts:action]
- `defineIntegration(spec)`: returns `{ server: McpServer, serveStdio(): Promise<void> }` [index.ts:defineIntegration]
- `MarkdownOptions`: `{ styles?: Partial<Record<string, string>>, showLinkHosts?: boolean }` [markdown.ts:MarkdownOptions]
- `safeUrl(raw): string | null`: the link target Kip makes clickable, or `null` [markdown.ts:safeUrl]
- `renderMarkdown(text, opts?): string`: Markdown to HTML fragments for Kip's own pages [markdown.ts:renderMarkdown]
- `markdownToEmailHtml(text, quoted?: { intro, text }): string`: a whole HTML document with inline styles [markdown.ts:markdownToEmailHtml]
- `markdownToText(text): string`: the plain-text part, Markdown marks removed [markdown.ts:markdownToText]

## Invariants

- Each action registers as one MCP tool with `annotations: { readOnlyHint: !!readOnly, destructiveHint: !!destructive }`; `_meta[KIP_META]` is present only when `risk` or `label` is set, and holds only the fields that are set [index.ts:defineIntegration]
- The server version defaults to `"0.1.0"` when `spec.version` is absent [index.ts:defineIntegration]
- A handler's string result is returned as-is; any other result is `JSON.stringify(out, null, 2)`; a thrown error becomes a text result with the error's `message` and `isError: true`, never a rejected call [index.ts:defineIntegration]
- The kit sets no default risk [index.ts:Action]. Kip decides the risk itself: a `risk` in `kip.config.json` wins. Otherwise Kip uses the declared `risk`, falling back to `read` for `readOnly` and `outside` for the rest, but only for bundled plugins or entries with `trustDeclaredRisk: true`. Every other tool is `outside` [packages/core/src/integrations.ts:loadIntegration]
- `KIP_META` is duplicated in `packages/core/src/integrations.ts` and must match it [packages/core/src/integrations.ts:KIP_META]
- All input text is HTML-escaped (`& < > " '`) before any tag is added; raw HTML never passes through [markdown.ts:esc, markdown.ts:inline]
- `safeUrl` accepts only `mailto:` addresses matching `local@domain`, and `http`/`https` URLs without a username or password. It returns a `mailto:` target as the trimmed string it was given, and an http(s) target as the normalized `URL.href` [markdown.ts:safeUrl]
- A link with an unsafe target renders as its escaped label text only [markdown.ts:inline]
- Every emitted link carries `rel="noopener noreferrer nofollow" target="_blank"` [markdown.ts:inline]
- Images are never emitted as `<img>`: they become a `span` note naming the alt text and the http(s) host. Without `styles` it has class `img-blocked`; with `styles` it has an inline style and no class [markdown.ts:inline] [markdown.ts:open]
- Headings shift down two levels and cap at `h5` (`#` becomes `h3`) [markdown.ts:renderBlocks]
- When `styles` is set, tags carry inline `style` attributes and no class names [markdown.ts:open]
- Code spans and fenced blocks are escaped and never formatted inside [markdown.ts:inline, markdown.ts:renderBlocks]
- Bare `http(s)` addresses are linked only when `safeUrl` accepts them [markdown.ts:inline]
- In `markdownToEmailHtml`, link hosts are hidden and the `quoted` email is escaped plain text, never parsed as Markdown [markdown.ts:markdownToEmailHtml]
- `renderMarkdown` emits only these tags: `p`, `br`, `strong`, `em`, `del`, `code`, `pre`, `ul`, `ol`, `li`, `blockquote`, `h3`-`h5`, `hr`, `table`/`thead`/`tbody`/`tr`/`th`/`td`, `a`, `span` (the file's header comment omits `del` and `span`). `markdownToEmailHtml` adds the document wrapper (`html`, `head`, `meta`, `body`, `div`) and, for `quoted`, a styled `p` and `blockquote` [markdown.ts:inline, markdown.ts:renderBlocks, markdown.ts:markdownToEmailHtml]
- NUL characters (`\u0000`) are stripped from inline text, since they mark stashed fragments. Fenced code blocks and `markdownToText` do not strip them [markdown.ts:inline] [markdown.ts:renderBlocks] [markdown.ts:markdownToText]
- Input is coerced with `String(text ?? "")`; `showLinkHosts` defaults to `true` [markdown.ts:renderMarkdown, markdown.ts:markdownToText]
- `\r\n` and `\r` normalize to `\n`, and tabs to four spaces, before parsing [markdown.ts:parse]

## Side Effects

- `defineIntegration` creates an `McpServer` in memory and registers tools; it does no I/O [index.ts:defineIntegration]
- `serveStdio()` connects the server to a `StdioServerTransport`, taking over the process's stdin and stdout [index.ts:defineIntegration]
- Handlers run the integration author's own code, which may have any side effect [index.ts:Action]
- `markdown.ts` is pure: no I/O, no network, no remote assets in its output [markdown.ts:renderMarkdown, markdown.ts:markdownToEmailHtml, markdown.ts:markdownToText]

## Verification

- Run: `npm test` from the repository root (covers `packages/integrations/test/markdown.test.ts`)
