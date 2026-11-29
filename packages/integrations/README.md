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
      input: { load_number: z.string(), driver: z.string() },
      handler: async (a) => api.post(`/loads/${a.load_number}/driver`, a),
    }),
  ],
}).serveStdio();
```

Then list it in `kip.config.json`:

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
scheduled work), `money` (always asks). Actions not listed default to
`outside`, so a new integration starts cautious.

**Labels** are what the owner sees on the approval card. Write them in plain
words.

Keep secrets in the integration's `env`, never in what it returns: anything an
action returns goes back to the AI model.

See `examples/crm/server.ts` for a working example.
