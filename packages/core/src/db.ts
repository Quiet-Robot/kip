// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// SQLite storage (node:sqlite, built into Node 22.13+). One file per Kip install,
// kept on the client's own box. No native modules to compile.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

const SCHEMA = `
create table if not exists runs (
  id text primary key,
  job text not null,
  title text not null,
  mode text not null,                -- 'owner' (someone asked) | 'background' (schedule or webhook)
  status text not null,              -- running | waiting_approval | done | failed | stopped
  route text not null,               -- 'cloud' | 'local'
  owner_text text not null,          -- JSON array of {at, text}: the only words that can grant permission
  messages text not null,            -- JSON: the model conversation, append-only
  pending text,                      -- JSON: tool calls decided so far in the current turn
  redactions text not null default '{}', -- JSON: token -> real value (never sent to a cloud model)
  result text,
  error text,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  steps integer not null default 0,
  created_at text not null,
  updated_at text not null
);
create table if not exists approvals (
  id text primary key,
  run_id text not null,
  tool_use_id text not null,
  tool text not null,
  args text not null,
  args_hash text not null,
  summary text not null,
  reason text not null,
  status text not null,              -- pending | approved | denied | used | expired
  decided_by text,
  decided_at text,
  note text,
  created_at text not null
);
create index if not exists approvals_status on approvals(status);
create table if not exists audit (
  seq integer primary key autoincrement,
  at text not null,
  run_id text,
  actor text not null,               -- 'kip', 'checker', 'owner:<name>', 'system', 'webhook'
  action text not null,
  detail text not null,
  prev_hash text not null,
  hash text not null
);
create table if not exists notes (
  id text primary key,
  text text not null,
  source_run text,
  source_quote text,
  created_at text not null
);
create table if not exists contacts (
  id text primary key,
  name text not null,
  email text,
  phone text,
  company text,
  status text not null default 'lead', -- lead | customer | closed
  notes text not null default '',
  last_contact_at text,
  created_at text not null
);
create table if not exists outbox (
  id text primary key,
  run_id text,
  kind text not null,                -- email | quote
  to_addr text,
  subject text,
  body text not null,
  status text not null,              -- draft | approved (ready, no mail server) | sent | failed
  sent_at text,
  created_at text not null
);
create table if not exists schedules (
  id text primary key,
  job text not null,
  every_minutes integer not null,
  input text not null default '{}',
  enabled integer not null default 1,
  last_run_at text,
  next_run_at text not null
);
create table if not exists tool_rules (
  tool text primary key,
  mode text not null,                -- decide | ask | off (chosen on the Rules page)
  changed_by text not null,
  changed_at text not null
);
create table if not exists apprentice_log (
  id text primary key,               -- what Kip would have done with an action apprentice mode refused (apprentice.ts)
  run_id text,
  job text,
  tool text not null,
  source text not null,
  risk text not null,
  summary text not null,
  args text not null,                -- JSON: the real arguments; this database only, never shared
  recipients text not null default '[]',
  would text not null,               -- allow | ask | block: Kip Check's verdict with apprentice mode off
  would_layer text not null,
  would_reason text not null,
  would_quote text,
  would_confidence real,
  answer text,                       -- auto | ask | never: the owner's answer to the daily question
  answered_by text,
  answered_at text,
  note text,
  created_at text not null
);
create index if not exists apprentice_log_answer on apprentice_log(answer);
create table if not exists apprentice_reads (
  tool text not null,                -- what Kip looked at while it watched (or 'missing': an action it doesn't have)
  target text not null,
  source text not null,
  count integer not null,
  days text not null,
  first_at text not null,
  last_at text not null,
  primary key (tool, target)
);
create table if not exists apprentice_recs (
  id text primary key,               -- the owner's Approve or Dismiss on one item of the apprentice report
  kind text not null,
  title text not null,
  status text not null,              -- approved | dismissed
  decided_by text not null,
  decided_at text not null
);
create virtual table if not exists docs using fts5(path unindexed, title, body, tokenize='porter unicode61');
create table if not exists doc_files (
  path text primary key,             -- a file from the documents folder, as stored in docs.path
  mtime_ms real not null,
  size integer not null
);
`;

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
  const hadDocFiles = !!db.prepare("select 1 from sqlite_master where name = 'doc_files'").get();
  db.exec(SCHEMA);
  // Added after 0.1.0. Before it, every document came from the documents
  // folder, so mark them all as folder files; the next index reads them again
  // and drops the ones that were removed from the folder.
  if (!hadDocFiles) db.exec("insert or ignore into doc_files (path, mtime_ms, size) select path, -1, -1 from docs");
  // Added after 0.1.0. Contacts saved before it were entered by the business,
  // so they start out trusted; see save_contact for what "verified" means.
  const cols = db.prepare("pragma table_info(contacts)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "verified")) db.exec("alter table contacts add column verified integer not null default 1");
  return db;
}

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

export function all<T>(db: Db, sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as T[];
}
export function one<T>(db: Db, sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as T | undefined;
}
export function run(db: Db, sql: string, ...params: unknown[]) {
  return db.prepare(sql).run(...(params as never[]));
}
