// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Keeps a plugin inside the one folder the business pointed it at. Paths come
// from the AI model, so every one is checked: no "..", no absolute paths, and
// no links that lead outside the folder.
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

export function folderFromEnv(name: string, what: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to the folder with your ${what}.`);
  return ensureFolder(value);
}

/** Makes the folder if needed and returns its real path. */
export function ensureFolder(value: string): string {
  const root = resolve(value);
  mkdirSync(root, { recursive: true });
  return realpathSync(root);
}

const inside = (root: string, p: string) => p === root || p.startsWith(root + sep);

/** Resolves a path the model gave, relative to root. Throws a plain message if it points anywhere else. */
export function safePath(root: string, given: string): string {
  const rel = given.trim().replace(/\\/g, "/");
  if (!rel || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new Error(`Use a file name inside the folder, like "prices.xlsx", not "${given}".`);
  const p = resolve(root, rel);
  if (!inside(root, p)) throw new Error(`"${given}" is outside the folder Kip may use.`);
  // Follow links for the part that exists, so a link can't lead out of the folder.
  let existing = p;
  while (!existsSync(existing)) existing = dirname(existing);
  if (!inside(root, realpathSync(existing))) throw new Error(`"${given}" is outside the folder Kip may use.`);
  return p;
}

export const shown = (root: string, p: string) => relative(root, p).split(sep).join("/");

/** Every file under root with one of these extensions, skipping hidden folders and Office lock files. */
export function listFiles(root: string, exts: string[], limit = 500): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (out.length >= limit) return;
      if (name.startsWith(".") || name.startsWith("~$")) continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (exts.includes(extname(name).toLowerCase())) out.push(shown(root, p));
    }
  };
  walk(root);
  return out;
}

/** Copies a file into <root>/.kip-backups before Kip changes it, so any change can be undone by hand. */
export function backup(root: string, p: string): string | null {
  if (!existsSync(p)) return null;
  const dir = join(root, ".kip-backups");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const ext = extname(p);
  const to = join(dir, `${basename(p, ext)}.${stamp}${ext}`);
  copyFileSync(p, to);
  return shown(root, to);
}

/** Turns "file is open in another program" errors into words an owner understands. */
export function plainWriteError(err: unknown, file: string): Error {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "EBUSY" || code === "EPERM" || code === "EACCES") return new Error(`Couldn't save ${file}. If it's open in Excel or another program, close it and try again.`);
  return err as Error;
}
