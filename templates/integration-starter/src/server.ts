// SPDX-License-Identifier: Apache-2.0
// A starter Kip integration: parts and prices from a supplier's catalog.
//
// Replace the catalog below with calls to the system you're connecting
// (a supplier portal, a CRM, an accounting package). Keep each action small
// and give it the lowest risk level that is honestly true.
import { z } from "zod";
import { action, defineIntegration } from "@quietrobot/kip-integrations";

const CATALOG: Record<string, { name: string; price: number; inStock: number }> = {
  "PV-200": { name: "1/2 in. ball valve", price: 12.4, inStock: 38 },
  "WH-50": { name: "50 gal. water heater", price: 689, inStock: 2 },
};

await defineIntegration({
  name: "supplier",
  actions: [
    action({
      name: "find_part",
      description: "Look up a part by its number: name, price and how many are in stock.",
      readOnly: true,
      risk: "read",
      input: { part: z.string().describe("Part number, like PV-200") },
      handler: ({ part }) => CATALOG[part.toUpperCase()] ?? `No part ${part} in the catalog.`,
    }),
    action({
      name: "reserve_part",
      description: "Hold parts for a job so nobody else takes them. Doesn't order or pay.",
      risk: "change",
      label: "Hold {quantity} x {part} for {job}",
      input: { part: z.string(), quantity: z.number().int().positive(), job: z.string() },
      handler: ({ part, quantity, job }) => `Held ${quantity} x ${part} for ${job}.`,
    }),
  ],
}).serveStdio();
