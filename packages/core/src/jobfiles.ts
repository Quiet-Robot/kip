// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Job files: a job written as a Markdown file instead of code, so anyone can
// write one (the way a "skill" works in other tools). The top of the file says
// what the job is called, which actions it may use and what to ask the owner;
// the rest is the instructions.
//
//   ---
//   id: price-check
//   name: Price check
//   description: Look up what we charge for a service.
//   route: auto
//   tools: search_documents, read_document, calculate
//   inputs:
//     - service: Which service? (required)
//     - notes: Anything else? (long)
//     - inquiry: Paste the customer's message (long, outside)
//   request: What do we charge for {service}? {notes}
//   ---
//   Find the current price sheet. Quote the exact line you used.
//
// A job file holds no code, so it can't do anything Kip couldn't already do:
// it only picks from the actions Kip has, and every action still goes through
// Kip Check. Only the `request` line counts as the owner's words; fields marked
// `outside` are handed to Kip as someone else's words.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { Job, JobInput } from "./jobs.ts";

export class JobFileError extends Error {}

const ROUTES = ["cloud", "local", "auto"] as const;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

function fill(template: string, input: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (_, k) => (input[k] ?? "").trim()).replace(/[ \t]+/g, " ").trim();
}

export function parseJobFile(text: string, where = "job file"): Job {
  const m = text.replace(/^﻿/, "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) throw new JobFileError(`${where}: start the file with a --- block that names the job.`);
  const [, head, body] = m;
  const fields: Record<string, string> = {};
  const inputs: JobInput[] = [];
  const outside: string[] = [];
  let inInputs = false;
  for (const raw of head.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const item = raw.match(/^\s+-\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.+?)\s*(?:\(([^)]*)\))?\s*$/);
    if (inInputs && item) {
      const flags = (item[3] ?? "").split(",").map((f) => f.trim().toLowerCase()).filter(Boolean);
      const unknown = flags.filter((f) => !["required", "long", "email", "outside"].includes(f));
      if (unknown.length) throw new JobFileError(`${where}: input "${item[1]}" has "${unknown[0]}"; use required, long, email or outside.`);
      inputs.push({ name: item[1], label: item[2], type: flags.includes("long") ? "textarea" : flags.includes("email") ? "email" : "text", required: flags.includes("required") });
      if (flags.includes("outside")) outside.push(item[1]);
      continue;
    }
    const kv = raw.match(/^([a-zA-Z]+)\s*:\s*(.*)$/);
    if (!kv) throw new JobFileError(`${where}: can't read the line "${raw.trim()}".`);
    inInputs = kv[1] === "inputs";
    if (!inInputs) fields[kv[1]] = kv[2].trim();
  }
  const known = ["id", "name", "description", "route", "tools", "inputs", "request", "standing", "effort"];
  const bad = Object.keys(fields).find((k) => !known.includes(k));
  if (bad) throw new JobFileError(`${where}: "${bad}" isn't a job setting. Use ${known.join(", ")}.`);
  for (const k of ["id", "name", "description", "request"]) if (!fields[k]) throw new JobFileError(`${where}: "${k}" is missing.`);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(fields.id)) throw new JobFileError(`${where}: id should be lowercase letters, digits and dashes.`);
  if (fields.route && !(ROUTES as readonly string[]).includes(fields.route)) throw new JobFileError(`${where}: route is cloud, local or auto.`);
  if (fields.effort && !(EFFORTS as readonly string[]).includes(fields.effort)) throw new JobFileError(`${where}: effort is ${EFFORTS.join(", ")}.`);
  const names = new Set(inputs.map((i) => i.name));
  for (const ref of fields.request.matchAll(/\{(\w+)\}/g)) {
    if (!names.has(ref[1])) throw new JobFileError(`${where}: request uses {${ref[1]}}, which isn't one of the inputs.`);
    // Someone else's words must never become the owner's words.
    if (outside.includes(ref[1])) throw new JobFileError(`${where}: {${ref[1]}} is marked outside, so it can't be part of the request (the owner's own words).`);
  }
  const instructions = body.trim();
  if (!instructions) throw new JobFileError(`${where}: write the job's instructions below the --- block.`);

  return {
    id: fields.id,
    name: fields.name,
    description: fields.description,
    route: (fields.route as Job["route"]) ?? "auto",
    tools: fields.tools ? fields.tools.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
    inputs,
    instructions,
    ownerRequest: (i) => fill(fields.request, i),
    outsideContent: outside.length ? (i) => outside.map((k) => (i[k] ?? "").trim()).filter(Boolean).join("\n\n") : undefined,
    standing: fields.standing || undefined,
    effort: (fields.effort as Job["effort"]) || undefined,
  };
}

/** Loads job files from files or folders (every .md inside a folder). */
export function loadJobFiles(paths: string[]): Job[] {
  const files = paths.flatMap((p) => {
    if (!existsSync(p)) throw new JobFileError(`There's no job file or folder at ${p}.`);
    return statSync(p).isDirectory() ? readdirSync(p).filter((f) => f.endsWith(".md")).sort().map((f) => join(p, f)) : [p];
  });
  const jobs = files.map((f) => parseJobFile(readFileSync(f, "utf8"), basename(f)));
  const seen = new Set<string>();
  for (const j of jobs) {
    if (seen.has(j.id) || j.id === "ask") throw new JobFileError(`Two jobs use the id "${j.id}".`);
    seen.add(j.id);
  }
  return jobs;
}
