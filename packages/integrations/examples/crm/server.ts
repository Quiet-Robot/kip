// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Example custom integration: a tiny job-ticket system kept in a JSON file.
// Stands in for a client's own dispatch, CRM or accounting system.
//
// In kip.config.json:
//   { "name": "tickets", "command": "npx", "args": ["tsx", "packages/integrations/examples/crm/server.ts"],
//     "env": { "TICKETS_FILE": "./data/tickets.json" },
//     "risk": { "list_tickets": "read", "create_ticket": "change" },
//     "labels": { "create_ticket": "Open a job ticket for {customer}: {summary}" } }
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { action, defineIntegration } from "../../src/index.ts";

const FILE = process.env.TICKETS_FILE ?? "./tickets.json";
type Ticket = { id: number; customer: string; summary: string; status: "open" | "done"; created: string };
const load = (): Ticket[] => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : []);
const save = (t: Ticket[]) => writeFileSync(FILE, JSON.stringify(t, null, 2));

await defineIntegration({
  name: "tickets",
  actions: [
    action({
      name: "list_tickets",
      description: "List job tickets, optionally only open ones or ones for a customer.",
      readOnly: true,
      input: { customer: z.string().optional(), open_only: z.boolean().optional() },
      handler: ({ customer, open_only }) =>
        load().filter((t) => (!customer || t.customer.toLowerCase().includes(customer.toLowerCase())) && (!open_only || t.status === "open")),
    }),
    action({
      name: "create_ticket",
      description: "Open a new job ticket for a customer.",
      input: { customer: z.string(), summary: z.string() },
      handler: ({ customer, summary }) => {
        const all = load();
        const t: Ticket = { id: (all.at(-1)?.id ?? 0) + 1, customer, summary, status: "open", created: new Date().toISOString() };
        save([...all, t]);
        return `Opened ticket #${t.id}.`;
      },
    }),
  ],
}).serveStdio();
