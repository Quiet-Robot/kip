// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// A small, safe calculator. It parses arithmetic itself (no eval, no code), so
// Kip can work out totals even when no sandbox is set up.

const FNS: Record<string, (...a: number[]) => number> = {
  round: (x, d = 0) => { const f = 10 ** d; return Math.round(x * f) / f; },
  floor: Math.floor, ceil: Math.ceil, abs: Math.abs, sqrt: Math.sqrt,
  min: Math.min, max: Math.max,
  sum: (...a) => a.reduce((s, v) => s + v, 0),
  avg: (...a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN),
};

export function calculate(expr: string): number {
  // "$1,200" -> 1200. A comma followed by a space separates function arguments.
  const src = expr.replace(/\$/g, "").replace(/(\d),(?=\d{3}(?!\d))/g, "$1").replace(/×/g, "*").replace(/÷/g, "/");
  let i = 0;
  const peek = () => { while (src[i] === " " || src[i] === "\t") i++; return src[i]; };
  const fail = (m: string): never => { throw new Error(`${m} at position ${i + 1}`); };

  function expression(): number {
    let v = term();
    for (;;) {
      const c = peek();
      if (c === "+") { i++; v += term(); } else if (c === "-") { i++; v -= term(); } else return v;
    }
  }
  function term(): number {
    let v = power();
    for (;;) {
      const c = peek();
      if (c === "*") { i++; v *= power(); } else if (c === "/") { i++; v /= power(); } else return v;
    }
  }
  function power(): number {
    const b = unary();
    if (peek() === "^") { i++; return b ** power(); }
    return b;
  }
  function unary(): number {
    const c = peek();
    if (c === "-") { i++; return -unary(); }
    if (c === "+") { i++; return unary(); }
    return primary();
  }
  function primary(): number {
    const c = peek();
    if (c === "(") { i++; const v = expression(); if (peek() !== ")") fail("Missing )"); i++; return v; }
    const num = /^\d*\.?\d+(?:e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) { i += num[0].length; return parseFloat(num[0]); }
    const name = /^[a-z]+/i.exec(src.slice(i));
    if (name) {
      const fn = FNS[name[0].toLowerCase()];
      if (!fn) fail(`Unknown function "${name[0]}"`);
      i += name[0].length;
      if (peek() !== "(") fail("Expected (");
      i++;
      const args: number[] = [];
      if (peek() !== ")") { args.push(expression()); while (peek() === ",") { i++; args.push(expression()); } }
      if (peek() !== ")") fail("Missing )");
      i++;
      return fn(...args);
    }
    return fail("Expected a number");
  }

  if (src.length > 2000) throw new Error("That calculation is too long");
  const v = expression();
  if (peek() !== undefined) fail("Unexpected character");
  if (!Number.isFinite(v)) throw new Error("The result isn't a finite number");
  return v;
}
