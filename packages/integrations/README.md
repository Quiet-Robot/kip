# Kip integration kit

A custom integration connects Kip to a business's own software: their dispatch
board, CRM, accounting package or a supplier portal. Each one is a small MCP
server. Kip starts it (or connects to it over HTTP), lists its actions, and runs
every call through Kip Check.

```ts
import { z } from "zod";
import { action, defineIntegration } from "@quietrobot/kip-integrations";

await defineIntegration({
  name: "dispatch",
  actions: [
    action({
      name: "find_load",
      description: "Look up a load by its number.",
      readOnly: true,                       // reads never need approval
      input: { load_number: z.string() },
      handler: async ({ load_number }) => api.get(`/loads/${load_number}`),
    }),
    action({
      name: "assign_driver",
      description: "Assign a driver to a load.",
      risk: "change",                       // Kip's risk level (config can override)
      label: "Assign {driver} to load {load_number}",
      input: { load_number: z.string(), driver: z.string() },
      handler: async (a) => api.post(`/loads/${a.load_number}/driver`, a),
    }),
  ],
}).serveStdio();
```

Then list it in `kip.config.json` (`risk` and `labels` here override what
the integration suggests):

```json
{
  "name": "dispatch",
  "command": "node",
  "args": ["--import", "tsx", "integrations/dispatch.ts"],
  "env": { "DISPATCH_API_KEY": "..." },
  "risk": { "find_load": "read", "assign_driver": "change" },
  "labels": { "assign_driver": "Assign {driver} to load {load_number}" }
}
```

**Risk levels:** `read` (never asks), `draft`, `compute`, `change` (checked
against what the owner asked), `outside` (checked, and always asks in
scheduled work), `money` (always asks). An action's risk comes from the
config, then from the action's own `risk`, then `read` if it's `readOnly`, and
otherwise `outside`, so a new integration starts cautious.

**Labels** are what the owner sees on the approval card. Write them in plain
words.

Keep secrets in the integration's `env`, never in what it returns: anything an
action returns goes back to the AI model. Write a password as `"${NAME}"` in
`env` and Kip reads it from `.env`, so it stays out of `kip.config.json`.

**Manifest.** To share an integration, add a `kip-integration.json` that lists
every action and what it reads, writes and sends, the websites it contacts
and the settings it needs. Kip loads only the listed actions and can run the
integration in a Sandbox. See [Building for Kip](../../docs/BUILDING.md) and
the [starter template](../../templates/integration-starter).

For working examples, see `examples/crm/server.ts` and Kip's free plugins in
[`packages/plugins`](../plugins/README.md).

