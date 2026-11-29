// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
//
// Invoices: turns a finished job into an invoice PDF, and keeps a simple list
// of which invoices are paid and which are still owed.
//
//   { "name": "invoices", "use": "invoices", "env": {
//       "INVOICES_FOLDER": "./Invoices",
//       "BUSINESS_NAME": "Northside Plumbing", "BUSINESS_ADDRESS": "12 Main St|Springfield, IN 46000",
//       "BUSINESS_PHONE": "(555) 555-0100", "BUSINESS_EMAIL": "office@example.com",
//       "INVOICE_PAYMENT_TERMS": "Pay by check or card. Thank you!", "INVOICE_DUE_DAYS": "30", "INVOICE_TAX_RATE": "7" } }
//
// All the math is done here in whole cents, never by the AI model. A new
// invoice is a draft: a PDF in the folder for the owner to look over. Kip
// never sends it on its own; emailing it is a separate step that asks first.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { action, defineIntegration } from "@quietrobot/kip-integrations";
import { folderFromEnv, plainWriteError, shown } from "./lib/files.ts";
import { PdfWriter } from "./lib/layout.ts";

const ROOT = folderFromEnv("INVOICES_FOLDER", "invoices");
const LEDGER = join(ROOT, "invoices.json");
const env = (k: string, d = "") => process.env[k]?.trim() || d;
const BUSINESS = {
  name: env("BUSINESS_NAME", "Your Business"),
  address: env("BUSINESS_ADDRESS").split(/\||\\n|\n/).map((s) => s.trim()).filter(Boolean),
  phone: env("BUSINESS_PHONE"),
  email: env("BUSINESS_EMAIL"),
};
const TERMS = env("INVOICE_PAYMENT_TERMS");
const DUE_DAYS = Number(env("INVOICE_DUE_DAYS", "30"));
const TAX_RATE = Number(env("INVOICE_TAX_RATE", "0"));
const PREFIX = env("INVOICE_PREFIX", "INV-");
const CURRENCY = env("INVOICE_CURRENCY", "USD");

interface Entry {
  number: string;
  customer: string;
  email?: string;
  date: string;
  due: string;
  total_cents: number;
  status: "unpaid" | "paid" | "void";
  paid_on?: string;
  paid_how?: string;
  file: string;
}

const load = (): Entry[] => (existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, "utf8")) : []);
function save(entries: Entry[]) {
  // Write then rename, so a crash can't leave half a file.
  const tmp = `${LEDGER}.tmp`;
  writeFileSync(tmp, JSON.stringify(entries, null, 2));
  renameSync(tmp, LEDGER);
}

const fmt = new Intl.NumberFormat("en-US", { style: "currency", currency: CURRENCY });
const money = (cents: number) => fmt.format(cents / 100);
const today = () => new Date().toLocaleDateString("en-CA");
const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("en-CA");
};
const longDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

function nextNumber(entries: Entry[]) {
  const nums = entries.map((e) => Number(e.number.slice(PREFIX.length))).filter(Number.isFinite);
  return `${PREFIX}${String((nums.length ? Math.max(...nums) : 1000) + 1)}`;
}

interface Line { description: string; quantity: number; unit_cents: number; amount_cents: number; taxable: boolean }

function totals(items: { description: string; quantity: number; unit_price: number; taxable?: boolean }[], taxRate: number, discount = 0) {
  const lines: Line[] = items.map((i) => {
    const unit = Math.round(i.unit_price * 100);
    return { description: i.description, quantity: i.quantity, unit_cents: unit, amount_cents: Math.round(i.quantity * unit), taxable: i.taxable ?? true };
  });
  const subtotal = lines.reduce((s, l) => s + l.amount_cents, 0);
  const discountCents = Math.min(Math.round(discount * 100), subtotal);
  const taxableCents = lines.filter((l) => l.taxable).reduce((s, l) => s + l.amount_cents, 0);
  // A discount lowers the taxable amount in proportion.
  const taxBase = subtotal ? Math.round(taxableCents - (discountCents * taxableCents) / subtotal) : 0;
  const tax = Math.round((taxBase * taxRate) / 100);
  return { lines, subtotal, discount: discountCents, tax, total: subtotal - discountCents + tax };
}

async function drawInvoice(inv: { number: string; date: string; due: string; customer: { name: string; address?: string; email?: string }; reference?: string; notes?: string; taxRate: number }, t: ReturnType<typeof totals>) {
  const pdf = await PdfWriter.create(`Invoice ${inv.number}`);
  const top = pdf.y;
  pdf.text(BUSINESS.name, { size: 16, bold: true });
  for (const l of [...BUSINESS.address, BUSINESS.phone, BUSINESS.email].filter(Boolean)) pdf.text(l, { size: 9.5, color: [0.35, 0.35, 0.35] });
  const right = pdf.width - pdf.margin;
  pdf.at("INVOICE", right, top - 20, 20, true);
  pdf.at(inv.number, right, top - 38, 10.5);
  pdf.at(`Date: ${longDate(inv.date)}`, right, top - 54, 9.5);
  pdf.at(`Due: ${longDate(inv.due)}`, right, top - 68, 9.5, true);
  pdf.y = Math.min(pdf.y, top - 80) - 14;
  pdf.text("BILL TO", { size: 8.5, bold: true, color: [0.4, 0.4, 0.4] });
  pdf.text(inv.customer.name, { bold: true });
  for (const l of (inv.customer.address ?? "").split(/\n|\|/).map((s) => s.trim()).filter(Boolean)) pdf.text(l, { size: 9.5 });
  if (inv.customer.email) pdf.text(inv.customer.email, { size: 9.5 });
  if (inv.reference) pdf.text(`Job: ${inv.reference}`, { size: 9.5, color: [0.35, 0.35, 0.35] });
  pdf.y -= 16;

  // Line items: description | qty | unit price | amount, amounts right-aligned.
  const cols = { qty: right - 200, unit: right - 90, amount: right };
  const head = () => {
    pdf.room(24);
    const y = pdf.y - 10;
    pdf.page.drawText("Description", { x: pdf.margin, y, size: 9, font: pdf.bold });
    pdf.at("Qty", cols.qty, y, 9, true);
    pdf.at("Unit price", cols.unit, y, 9, true);
    pdf.at("Amount", cols.amount, y, 9, true);
    pdf.y -= 14;
    pdf.rule(3);
  };
  head();
  for (const l of t.lines) {
    const desc = pdf.wrap(l.description + (l.taxable || !inv.taxRate ? "" : " (no tax)"), 10, cols.qty - 50 - pdf.margin);
    const h = desc.length * 13.5 + 6;
    if (pdf.y - h < pdf.margin) { pdf.newPage(); head(); }
    const y = pdf.y - 10;
    desc.forEach((d, i) => pdf.page.drawText(d, { x: pdf.margin, y: y - i * 13.5, size: 10, font: pdf.font }));
    pdf.at(String(l.quantity), cols.qty, y, 10);
    pdf.at(money(l.unit_cents), cols.unit, y, 10);
    pdf.at(money(l.amount_cents), cols.amount, y, 10);
    pdf.y -= h;
  }
  pdf.rule(4);
  const sum = (label: string, cents: number, bold = false, size = 10) => {
    pdf.room(18);
    const y = pdf.y - size;
    pdf.at(label, cols.unit, y, size, bold);
    pdf.at(money(cents), cols.amount, y, size, bold);
    pdf.y -= size + 7;
  };
  sum("Subtotal", t.subtotal);
  if (t.discount) sum("Discount", -t.discount);
  if (inv.taxRate) sum(`Tax (${inv.taxRate}%)`, t.tax);
  sum("Total due", t.total, true, 12);
  pdf.y -= 16;
  if (inv.notes) pdf.text(inv.notes, { size: 9.5, gap: 8 });
  if (TERMS) pdf.text(TERMS, { size: 9.5, color: [0.35, 0.35, 0.35] });
  return pdf.save();
}

const describeEntry = (e: Entry) => {
  const late = e.status === "unpaid" && e.due < today() ? `, OVERDUE since ${e.due}` : "";
  return `${e.number}  ${e.customer}  ${money(e.total_cents)}  ${e.status === "paid" ? `paid ${e.paid_on}${e.paid_how ? ` (${e.paid_how})` : ""}` : e.status === "void" ? "canceled" : "unpaid"}${e.status === "unpaid" ? `, due ${e.due}` : ""}${late}  [${e.file}]`;
};

await defineIntegration({
  name: "invoices",
  actions: [
    action({
      name: "make_invoice",
      description: "Make an invoice PDF for finished work. Give each line's description, quantity and unit price; Kip works out the totals and tax itself and numbers the invoice. Saved for the owner to look over; nothing is sent.",
      risk: "draft",
      label: "Make an invoice for {customer_name}",
      input: {
        customer_name: z.string().min(1),
        customer_address: z.string().optional().describe("Lines separated by | or new lines"),
        customer_email: z.string().optional(),
        items: z.array(z.object({
          description: z.string().min(1),
          quantity: z.number().positive(),
          unit_price: z.number().min(0).describe("In dollars, e.g. 185 or 42.50"),
          taxable: z.boolean().optional().describe("Default true. Set false for labor in states that don't tax it, for example."),
        })).min(1).max(100),
        tax_rate: z.number().min(0).max(30).optional().describe(`Percent. Leave out for the business's usual rate (${TAX_RATE}%).`),
        discount: z.number().min(0).optional().describe("Dollars off the subtotal"),
        job_reference: z.string().optional(),
        notes: z.string().optional(),
        date: isoDate.optional(),
        due_days: z.number().int().min(0).max(365).optional(),
      },
      handler: async (a) => {
        const entries = load();
        const number = nextNumber(entries);
        const date = a.date ?? today();
        const due = addDays(date, a.due_days ?? DUE_DAYS);
        const taxRate = a.tax_rate ?? TAX_RATE;
        const t = totals(a.items, taxRate, a.discount);
        const safeCustomer = a.customer_name.replace(/[^\p{L}\p{N} .&'-]/gu, "").trim().slice(0, 40) || "customer";
        const dir = join(ROOT, date.slice(0, 4));
        mkdirSync(dir, { recursive: true });
        const file = join(dir, `${number} ${safeCustomer}.pdf`);
        const bytes = await drawInvoice({ number, date, due, customer: { name: a.customer_name, address: a.customer_address, email: a.customer_email }, reference: a.job_reference, notes: a.notes, taxRate }, t);
        try { writeFileSync(file, bytes); } catch (e) { throw plainWriteError(e, shown(ROOT, file)); }
        save([...entries, { number, customer: a.customer_name, email: a.customer_email, date, due, total_cents: t.total, status: "unpaid", file: shown(ROOT, file) }]);
        const lines = t.lines.map((l) => `  ${l.description}: ${l.quantity} x ${money(l.unit_cents)} = ${money(l.amount_cents)}`).join("\n");
        return `Made invoice ${number} for ${a.customer_name}, saved as ${shown(ROOT, file)} for the owner to look over. Nothing was sent.\n${lines}\n  Subtotal ${money(t.subtotal)}${t.discount ? `, discount -${money(t.discount)}` : ""}${taxRate ? `, tax (${taxRate}%) ${money(t.tax)}` : ""}\n  Total due ${money(t.total)} by ${due}`;
      },
    }),
    action({
      name: "list_invoices",
      description: "List invoices, newest first: who, how much, and whether they're paid, owed or overdue.",
      readOnly: true,
      input: { status: z.enum(["unpaid", "overdue", "paid", "canceled", "all"]).optional(), customer: z.string().optional() },
      handler: ({ status, customer }) => {
        const t = today();
        const rows = load().filter((e) =>
          (!customer || e.customer.toLowerCase().includes(customer.toLowerCase())) &&
          (!status || status === "all" || (status === "overdue" ? e.status === "unpaid" && e.due < t : e.status === (status === "canceled" ? "void" : status)))).reverse();
        if (!rows.length) return "No invoices match.";
        const owed = rows.filter((e) => e.status === "unpaid").reduce((s, e) => s + e.total_cents, 0);
        return `${rows.slice(0, 100).map(describeEntry).join("\n")}${owed ? `\nStill owed on these: ${money(owed)}` : ""}`;
      },
    }),
    action({
      name: "mark_invoice_paid",
      description: "Record that an invoice was paid. This only updates Kip's list; it doesn't move any money.",
      risk: "change",
      label: "Mark invoice {number} as paid",
      input: { number: z.string(), paid_on: isoDate.optional(), how: z.string().optional().describe('e.g. "check 1042" or "card"') },
      handler: ({ number, paid_on, how }) => {
        const entries = load();
        const e = entries.find((x) => x.number.toLowerCase() === number.trim().toLowerCase());
        if (!e) throw new Error(`There's no invoice ${number}.`);
        if (e.status === "void") throw new Error(`${e.number} was canceled.`);
        e.status = "paid";
        e.paid_on = paid_on ?? today();
        if (how) e.paid_how = how;
        save(entries);
        return `Marked ${e.number} (${e.customer}, ${money(e.total_cents)}) as paid on ${e.paid_on}.`;
      },
    }),
    action({
      name: "cancel_invoice",
      description: "Cancel (void) an invoice that was made by mistake. It stays on the list marked canceled; the number is never reused.",
      risk: "change",
      label: "Cancel invoice {number}",
      input: { number: z.string() },
      handler: ({ number }) => {
        const entries = load();
        const e = entries.find((x) => x.number.toLowerCase() === number.trim().toLowerCase());
        if (!e) throw new Error(`There's no invoice ${number}.`);
        if (e.status === "paid") throw new Error(`${e.number} is already paid, so it can't be canceled.`);
        e.status = "void";
        save(entries);
        return `Canceled ${e.number} for ${e.customer}.`;
      },
    }),
  ],
}).serveStdio();
