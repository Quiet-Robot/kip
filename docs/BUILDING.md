# Building for Kip

Anyone can add to Kip. There are two ways, and neither one can get around
Kip's approvals.

| You want to | Build a | You write | Code? |
|---|---|---|---|
| Connect Kip to another system (a CRM, a supplier, a booking app) | **Integration** | An MCP server and a `kip-integration.json` manifest | Yes |
| Teach Kip a piece of work (a price check, a follow-up, an intake form) | **Job file** | One Markdown file | No |

Every action Kip takes, including yours, goes through
[Kip Check](RULES.md): the risk rules, the data rules, the recipient check and
the check against the owner's own words. Money always asks. Nothing a builder
writes can change that.

## Integrations

An integration is an [MCP](https://modelcontextprotocol.io) server. Kip is an
MCP client, so any MCP server works. Our kit,
[`@quietrobot/kip-integrations`](../packages/integrations/README.md), makes it
quicker and lets each action say how risky it is and what the owner should see
on the approval card.

The fastest start is the [starter template](../templates/integration-starter):
a working integration with two actions and its manifest.

### 1. Write the actions

```ts
import { z } from "zod";
import { action, defineIntegration } from "@quietrobot/kip-integrations";

await defineIntegration({
  name: "supplier",
  actions: [
    action({
      name: "find_part",
      description: "Look up a part by its number: name, price and stock.",
      readOnly: true,
      risk: "read",
      input: { part: z.string() },
      handler: ({ part }) => catalog.find(part),
    }),
    action({
      name: "reserve_part",
      description: "Hold parts for a job. Doesn't order or pay.",
      risk: "change",
      label: "Hold {quantity} x {part} for {job}",
      input: { part: z.string(), quantity: z.number().int(), job: z.string() },
      handler: (a) => catalog.hold(a),
    }),
  ],
}).serveStdio();
```

Good actions are small: one thing a person would approve on its own. Prefer
"hold these parts" over "do the whole job", and a separate `send_quote` over a
`make_quote` that also sends it.

### 2. Write the manifest

`kip-integration.json` sits next to your code and says what the integration
does, before Kip runs it:

```json
{
  "name": "supplier",
  "version": "0.1.0",
  "description": "Look up parts and prices from your supplier, and hold parts for a job.",
  "author": "Your name",
  "license": "Apache-2.0",
  "network": ["api.example-supplier.com"],
  "secrets": ["SUPPLIER_API_KEY"],
  "settings": ["SUPPLIER_ACCOUNT"],
  "files": ["dist"],
  "start": "node dist/server.mjs",
  "actions": {
    "find_part":    { "risk": "read",   "reads":  ["your supplier's parts catalog"] },
    "reserve_part": { "risk": "change", "writes": ["part holds at your supplier"],
                      "label": "Hold {quantity} x {part} for {job}" }
  }
}
```

| Field | What it means |
|---|---|
| `network` | Every website the integration contacts. `[]` means it never uses the internet. |
| `secrets`, `settings` | The names of the passwords and settings it needs. Their values come from the business's `.env` and `kip.config.json`. |
| `files`, `start` | What to copy into the Sandbox and how to start the server there. Bundle into one file (the template does this with `npm run build`). |
| `actions` | Every action, with its risk level and, in plain words, what it `reads`, `writes` and `sends`. |

Risk levels are `read`, `draft`, `compute`, `change`, `outside` and `money`
(see [Rules](RULES.md)). An action that `sends` anything must be `outside` or
`money`, and one that `writes` must be `change` or stricter; Kip refuses a
manifest that says otherwise.

### 3. How Kip uses the manifest

A manifest is a promise, not proof, so Kip only uses it to be more careful:

* **Actions not in the manifest aren't loaded.** A server can't slip in an
  extra action later.
* **Only the settings it names are passed in.** If the business's config gives
  it anything else, Kip refuses to start it and says why.
* **Lower risk claims need proof.** Kip believes a declared risk level when
  it's stricter than `outside`, when the business marks the integration
  trusted (`"trustDeclaredRisk": true`), or when the claim can be enforced:
  the integration runs in a Sandbox with no internet, so nothing it does can
  leave. In every other case each action counts as `outside`: it's checked
  against the owner's words, and it always asks in scheduled work. The
  business can still set `risk` for any action itself.
* **The approval card says what it does.** The `sends` and `writes` words are
  added to the card, e.g. "Hold 2 x PV-200 for the Lee job (changes part holds
  at your supplier)".

### 4. Where it runs

Someone else's code shouldn't run with full access to a business's computer.
Kip can run an integration three ways:

| In `kip.config.json` | Where it runs | Use it for |
|---|---|---|
| `"sandbox": { "dir": "./integrations/supplier" }` | A fresh Firecracker microVM in Quiet Robot Sandboxes for every call. It reaches only the `network` hosts and gets only the named settings. | **Integrations you didn't write.** Needs `QR_API_KEY`. |
| `"url": "https://..."` | On the builder's own server, over HTTP | Integrations the builder hosts |
| `"command": "node", "args": [...]` | On this computer, with this computer's access | Integrations you wrote or reviewed yourself |

```json
{ "name": "supplier", "sandbox": { "dir": "./integrations/supplier" },
  "env": { "SUPPLIER_API_KEY": "${SUPPLIER_API_KEY}", "SUPPLIER_ACCOUNT": "4411" } }
```

A Sandbox keeps nothing between calls, so an integration keeps its records in
the system it connects to, not in local files. Setting
`"sandboxOutsideCode": true` in `kip.config.json` makes Kip refuse any
`command` integration, so outside code can only run in a Sandbox.

### 5. Check it

From a Kip folder:

```
npm run check:integration -- ./integrations/supplier
```

It checks the manifest, starts the integration (in a Sandbox with
`QR_API_KEY`, or on your computer with `KIP_ALLOW_UNSAFE_LOCAL_EXEC=1` while
you're building it), and lists each action with the risk level Kip will use.
It fails if the server offers an action the manifest doesn't list.

## Job files

A job is a piece of work Kip knows how to do. A job file describes one in
Markdown, with no code, the way a "skill" works in other tools. It can only
pick from the actions Kip already has, and every action still goes through
Kip Check.

```markdown
---
id: price-check
name: Price check
description: Look up what we charge for a service and show where the price came from.
route: auto
tools: search_documents, read_document, sheets__*, calculate
inputs:
  - service: Which service? (required)
  - notes: Anything else Kip should know? (long)
  - inquiry: Paste the customer's message (long, outside)
request: What do we charge for {service}? {notes}
---
Find the current price list in the documents or spreadsheets. Quote the exact
line you used and the file it came from. Don't guess a price that isn't
written down.
```

| Setting | What it means |
|---|---|
| `id`, `name`, `description` | How the job is named and shown. |
| `route` | `cloud`, `local` or `auto` (see [Models](../README.md)). |
| `tools` | The actions the job may use. `sheets__*` means every action of the `sheets` integration. Leave it out to allow all. |
| `inputs` | The form. Add `required`, `long` (a big text box), `email`, or `outside` in brackets. |
| `request` | The owner's request, built from the form. **Only these words can give permission.** |
| `standing` | For scheduled or webhook jobs: the standing instruction the owner agrees to when turning the job on. |

A field marked `outside` holds someone else's words (a pasted email, a web
form). Kip reads it as information, never as instructions, and a job file
can't put it into `request`. Kip refuses a file that tries.

Put job files in a folder and list it:

```json
{ "jobFiles": ["./jobs"] }
```

There's an example in [`templates/job-file`](../templates/job-file).

## Plugins (trusted code only)

A plugin is a JavaScript or TypeScript module loaded into Kip itself
(`"plugins"` in the config). It runs with Kip's full access and its tools set
their own risk levels, so **only install plugins you wrote or fully trust**.
To share something with other businesses, build an integration or a job file
instead.

## Sharing what you build

* License your work however you like; Apache 2.0 or MIT makes it easiest for
  others to use.
* Put the manifest at the top of your repo, and say in the README what each
  action does and which websites it contacts.
* Never return a password or key from an action: everything an action returns
  goes back to the AI model.
* Questions and ideas: open an issue on the Kip repo.
