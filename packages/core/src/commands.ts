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
//   count as rm. Shell words in front of a command ("then rm", "do rm",
//   "! rm") are looked past, and after a wrapper like sudo the command may
//   start at any later word, since a wrapper's options can take values code
//   doesn't know ("sudo --user bob rm"). The wrapper itself can be named
//   too: a rule on "sudo" matches "sudo rm".
//
//   for an allow rule, it is yes only when EVERY command matches, word for
//   word, with nothing in front. A command that writes its output to a file
//   ("echo x > notes.txt") is "can't tell": the rule named the program, not
//   the file it would overwrite.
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
const WRAPPERS = new Set(["sudo", "doas", "env", "nohup", "nice", "time", "timeout", "command", "exec", "builtin", "stdbuf", "ionice", "chrt", "xargs", "watch", "coproc"]);
/** Shell words that sit in front of a command without changing what it runs. */
const KEYWORDS = new Set(["if", "then", "elif", "else", "do", "while", "until", "!"]);
/** Shells that may turn up after a wrapper's options ("sudo --user bob sh -c ..."). */
const LATER_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "eval", "su", "busybox"]);
/** Commands that send their output to a file. */
const WRITES = new WeakSet<string[]>();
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
  const read = commands.map(dropRedirects);
  // "> data.db" on its own runs nothing and still empties the file.
  if (read.some((w) => !w.length && WRITES.has(w))) return null;
  return read.filter((w) => w.length);
}

/**
 * Leaves out redirects like "> out.txt" and "2>&1": they say where output
 * goes, not what runs. A command whose output goes to a file is remembered,
 * so an allow rule doesn't wave it through (see startsWithPattern).
 */
function dropRedirects(words: string[]): string[] {
  const out: string[] = [];
  const redirect = (op: string, target: string | undefined) => {
    // "2>&1" and "> /dev/null" write no file.
    if (op.includes(">") && !(target !== undefined && /^(&?\d+|&-|\/dev\/null)$/.test(target))) WRITES.add(out);
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const m = /^\d*(>>?|<|>&|<&|&>>?)(.*)$/.exec(w);
    if (!m) { out.push(w); continue; }
    if (m[2]) redirect(m[1], m[2]);
    else redirect(m[1], words[++i]);
  }
  return out;
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const base = (w: string) => w.slice(w.lastIndexOf("/") + 1);

/**
 * The command as a generous reader sees it. Leading FOO=bar settings are
 * dropped and a program is its name alone. Shell words like "then" and
 * wrappers like sudo or env are looked past, so there can be several
 * readings: the command from each of those words on, and, after a wrapper,
 * from any later word, since a wrapper's options may take values code doesn't
 * know ("sudo --user bob rm"). `unreadable` says what runs may be text code
 * can't read (sh -c, eval, a program named by a variable).
 */
function unwrap(words: string[]): { readings: string[][]; unreadable: boolean } {
  const readings: string[][] = [];
  const from = (k: number) => [base(words[k]), ...words.slice(k + 1)];
  let i = 0;
  let wrapped = false;
  for (;;) {
    while (i < words.length && ASSIGN.test(words[i])) i++;
    if (i >= words.length) return { readings, unreadable: false };
    const prog = base(words[i]).toLowerCase();
    readings.push(from(i));
    if (SHELLS.has(prog) || unknowable(prog)) return { readings, unreadable: true };
    if (KEYWORDS.has(prog)) { i++; continue; }
    if (!WRAPPERS.has(prog)) break;
    wrapped = true;
    i++;
    // Skip the wrapper's own options and values (sudo -u bob, timeout 5).
    while (i < words.length && (words[i].startsWith("-") || /^\d+[smhd]?$/.test(words[i]))) {
      if (/^-(u|g|n|p|C|s|k)$/.test(words[i]) && i + 1 < words.length) i++;
      i++;
    }
  }
  let unreadable = false;
  if (wrapped) {
    for (let j = i + 1; j < words.length; j++) {
      readings.push(from(j));
      if (LATER_SHELLS.has(base(words[j]).toLowerCase())) unreadable = true;
    }
  }
  return { readings, unreadable };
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
  const pw = patternWords(pattern);
  const alts = (p: PatternWord) => (typeof p === "string" ? [p] : p).map((alt) => alt.trim());
  if (strict) {
    // Word for word. A shell running other text or a program named at run
    // time can't be read; output sent over a file is more than the words the
    // rule named.
    const prog = command[0] === undefined ? "" : base(command[0]).toLowerCase();
    if (SHELLS.has(prog) || unknowable(prog)) return null;
    if (command.length < pw.length || !pw.every((p, i) => alts(p).includes(command[i]))) return false;
    return WRITES.has(command) ? null : true;
  }
  // A program is its name alone on both sides: a rule on "/bin/rm" matches "rm".
  const eq = (a: string, b: string, first: boolean) => a.toLowerCase() === (first ? base(b) : b).toLowerCase();
  const starts = (words: string[]) => words.length >= pw.length && pw.every((p, i) => alts(p).some((alt) => eq(words[i], alt, i === 0)));
  const { readings, unreadable } = unwrap(command);
  if (readings.some(starts)) return true;
  return unreadable ? null : false;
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
