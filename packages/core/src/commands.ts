// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Command rules: reading the shell commands inside an action, so the owner's
// logic rules can say which commands always run, always ask, or are refused.
//
// The rule shape follows the idea of prefix rules in OpenAI Codex's
// execpolicy (Apache 2.0): a command matches when its words start with the
// rule's words, and any word in the pattern may be a list of alternatives,
// like ["git", ["push", "pull"]]. This file is our own code, written for Kip.
//
// A shell line can hold several commands ("ls && rm -rf data"), so a test on
// commands is always read the careful way (see logic.ts):
//
//   for a block or ask rule, it is yes when ANY one command matches, and the
//   program is matched by its name alone, so "/bin/rm" and "sudo rm" both
//   count as rm.
//
//   for an allow rule, it is yes only when EVERY command matches, word for
//   word, with nothing in front.
//
// Anything code can't read for sure, like $( ), backticks, "sh -c", "eval"
// or an unclosed quote, is "can't tell", so it is never allowed by a rule and
// always held by one.

/** One word of a pattern: a word, or a list of words any of which may be there. */
export type PatternWord = string | string[];

/** A command pattern: its words in order. "git push" is short for ["git", "push"]. */
export type CommandPattern = string | PatternWord[];

/** The commands of an action: each is its list of words. null means code couldn't read them. */
export type Commands = string[][] | null;

/** Programs that run another program given after them. */
const WRAPPERS = new Set(["sudo", "doas", "env", "nohup", "nice", "time", "timeout", "command", "exec", "builtin", "stdbuf", "ionice", "chrt", "xargs", "watch"]);
/** Programs that run text as a new shell program, which code can't read. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "eval", "source", ".", "su", "busybox"]);

/**
 * Splits shell code into its simple commands, each a list of words, the way a
 * POSIX shell reads quotes, backslashes and the separators ; && || | & and new
 * lines. Returns null for anything it can't read for sure.
 */
export function splitShell(code: string): Commands {
  if (code.length > 100_000) return null;
  const commands: string[][] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  const endWord = () => { if (inWord) { words.push(word); word = ""; inWord = false; } };
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "\\") {
      if (i + 1 >= code.length) return null;
      if (code[i + 1] === "\n") { i++; continue; }
      word += code[++i]; inWord = true; continue;
    }
    if (c === "'") {
      const end = code.indexOf("'", i + 1);
      if (end < 0) return null;
      word += code.slice(i + 1, end); inWord = true; i = end; continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (; j < code.length && code[j] !== '"'; j++) {
        if (code[j] === "`" || (code[j] === "$" && code[j + 1] === "(")) return null;
        if (code[j] === "\\" && j + 1 < code.length) { word += code[++j]; continue; }
        word += code[j];
      }
      if (j >= code.length) return null;
      inWord = true; i = j; continue;
    }
    if (c === "`") return null;
    if (c === "$" && code[i + 1] === "(") return null;
    if ((c === "<" || c === ">") && code[i + 1] === "(") return null;
    if (c === "(" || c === ")" || ((c === "{" || c === "}") && !inWord)) return null;
    if (c === "#" && !inWord) { const nl = code.indexOf("\n", i); i = nl < 0 ? code.length : nl - 1; continue; }
    // "2>&1" and "&>out" are redirects, not separators.
    if (c === "&" && ((inWord && /[<>]$/.test(word)) || code[i + 1] === ">")) { word += c; inWord = true; continue; }
    if (c === ";" || c === "\n" || c === "&" || c === "|") { endCommand(); continue; }
    if (c === "<" && code[i + 1] === "<") return null; // here-documents carry a second program
    if (c === " " || c === "\t" || c === "\r") { endWord(); continue; }
    word += c; inWord = true;
  }
  endCommand();
  return commands.map(dropRedirects).filter((w) => w.length);
}

/** Leaves out redirects like "> out.txt" and "2>&1": they say where output goes, not what runs. */
function dropRedirects(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\d*(>>?|<|>&|<&|&>>?)$/.test(w)) { i++; continue; }
    if (/^\d*(>>?|<|>&|<&|&>>?)./.test(w)) continue;
    out.push(w);
  }
  return out;
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const base = (w: string) => w.slice(w.lastIndexOf("/") + 1);

/**
 * The command as a generous reader sees it: leading FOO=bar settings and
 * wrappers like sudo or env are dropped, and the program is its name alone.
 * null when what runs is text code can't read (sh -c, eval).
 */
function unwrap(words: string[]): string[] | null {
  let i = 0;
  for (;;) {
    while (i < words.length && ASSIGN.test(words[i])) i++;
    if (i >= words.length) return [];
    const prog = base(words[i]).toLowerCase();
    if (SHELLS.has(prog) || unknowable(prog)) return null;
    if (!WRAPPERS.has(prog)) break;
    i++;
    // Skip the wrapper's own options and values (sudo -u bob, timeout 5).
    while (i < words.length && (words[i].startsWith("-") || /^\d+[smhd]?$/.test(words[i]))) {
      if (/^-(u|g|n|p|C|s|k)$/.test(words[i]) && i + 1 < words.length) i++;
      i++;
    }
  }
  return [base(words[i]), ...words.slice(i + 1)];
}

/** A program name made at run time ($TOOL, a * pattern) can't be read. */
const unknowable = (prog: string | undefined) => prog !== undefined && /[$*?[]/.test(prog);

/** The pattern as a list of words. */
export function patternWords(p: CommandPattern): PatternWord[] {
  return typeof p === "string" ? p.trim().split(/\s+/).filter(Boolean) : p;
}

/** Checks a pattern's shape; returns a message, or null when it is fine. */
export function patternProblem(p: unknown): string | null {
  if (typeof p === "string") return p.trim() ? null : "a command pattern can't be empty";
  if (!Array.isArray(p) || !p.length) return 'a command pattern is a list of words, like ["git", "push"], or text like "git push"';
  for (const w of p) {
    const ok = typeof w === "string" ? !!w.trim() && !/\s/.test(w.trim()) : Array.isArray(w) && w.length > 0 && w.every((x) => typeof x === "string" && x.trim() && !/\s/.test(x.trim()));
    if (!ok) return "each word of a command pattern is one word, or a list of words that may be there instead";
  }
  return null;
}

/** Does one command start with the pattern? `strict` matches word for word; otherwise sudo, env and paths are looked past and case is ignored. */
export function startsWithPattern(command: string[], pattern: CommandPattern, strict: boolean): boolean | null {
  const words = strict ? command : unwrap(command);
  if (words === null || unknowable(words[0])) return null;
  const pw = patternWords(pattern);
  if (words.length < pw.length) return false;
  const eq = (a: string, b: string) => (strict ? a === b : a.toLowerCase() === b.toLowerCase());
  return pw.every((p, i) => (typeof p === "string" ? [p] : p).some((alt) => eq(words[i], alt.trim())));
}

/** Argument names that carry a shell command. */
const COMMAND_KEY = /^(command|cmd|commands|shell_command|script)$/i;

/**
 * Every shell command an action would run: the code of a shell run_code
 * action, plus any argument named command, cmd or script (text is read as
 * shell; a list of words is one command as it is). [] when there are none.
 */
export function commandsOf(tool: string, args: Record<string, unknown>, extraKeys: string[] = []): Commands {
  const out: string[][] = [];
  const add = (c: Commands) => { if (c === null) return false; out.push(...c); return true; };
  if (tool === "run_code" && args.language === "shell" && typeof args.code === "string") {
    if (!add(splitShell(args.code))) return null;
  }
  const extra = new Set(extraKeys.map((k) => k.toLowerCase()));
  let unreadable = false;
  const visit = (v: unknown, key: string, depth: number) => {
    if (depth > 6 || unreadable) return;
    if (COMMAND_KEY.test(key) || extra.has(key.toLowerCase())) {
      if (typeof v === "string") { if (!add(splitShell(v))) unreadable = true; return; }
      if (Array.isArray(v) && v.length && v.every((x) => typeof x === "string")) { out.push(v as string[]); return; }
      if (Array.isArray(v) && v.every((x) => typeof x === "string" || (Array.isArray(x) && x.every((y) => typeof y === "string")))) {
        for (const x of v) { if (typeof x === "string") { if (!add(splitShell(x))) { unreadable = true; return; } } else out.push(x as string[]); }
        return;
      }
    }
    if (Array.isArray(v)) { v.forEach((x) => visit(x, key, depth + 1)); return; }
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) visit(x, k, depth + 1);
  };
  for (const [k, v] of Object.entries(args)) {
    if (tool === "run_code" && k === "code") continue;
    visit(v, k, 0);
  }
  return unreadable ? null : out;
}
