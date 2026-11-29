// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Per-client data rules: what counts as sensitive, and what happens to it.
//
//   keep_local  a run that touches it is answered by the local model only
//   redact      cloud models see a placeholder like [SSN_1]; tools get the real value
//   block       the run stops and tells the owner why
//
// Detection is plain pattern matching on purpose: it is predictable, testable
// and cannot be talked out of a decision.

export type SensitiveAction = "keep_local" | "redact" | "block";

export interface DataRule {
  id: string;
  label: string;           // shown to the owner, e.g. "Social Security numbers"
  pattern: string;         // JS regular expression source
  flags?: string;
  action: SensitiveAction;
  /** May this kind of data leave the building through an outside tool (email, integrations)? */
  mayLeave?: boolean;
}

export const DEFAULT_RULES: DataRule[] = [
  { id: "ssn", label: "Social Security numbers", pattern: String.raw`\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b`, action: "redact" },
  { id: "card", label: "Payment card numbers", pattern: String.raw`\b(?:\d[ -]?){13,19}\b`, action: "redact", },
  { id: "bank", label: "Bank account and routing numbers", pattern: String.raw`\b(?:routing|account|acct|aba)\s*(?:no\.?|number|#)?\s*[:#]?\s*\d{6,17}\b`, flags: "i", action: "redact" },
  { id: "password", label: "Passwords", pattern: String.raw`\b(?:password|passcode|pwd)\s*[:=]\s*\S+`, flags: "i", action: "block" },
  { id: "health", label: "Health record numbers", pattern: String.raw`\b(?:MRN|medical record)\s*(?:no\.?|number|#)?\s*[:#]?\s*[A-Z0-9-]{5,}\b`, flags: "i", action: "keep_local" },
];

export interface Finding {
  rule: DataRule;
  match: string;
}

function luhn(digits: string) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export class DataRules {
  constructor(public rules: DataRule[] = DEFAULT_RULES) {}

  scan(text: string): Finding[] {
    const out: Finding[] = [];
    for (const rule of this.rules) {
      const re = new RegExp(rule.pattern, (rule.flags ?? "").replace("g", "") + "g");
      for (const m of text.matchAll(re)) {
        if (rule.id === "card") {
          const d = m[0].replace(/\D/g, "");
          if (d.length < 13 || d.length > 19 || !luhn(d)) continue;
        }
        out.push({ rule, match: m[0] });
      }
    }
    return out;
  }

  /** The strictest action any finding calls for. */
  strictest(findings: Finding[]): SensitiveAction | null {
    if (findings.some((f) => f.rule.action === "block")) return "block";
    if (findings.some((f) => f.rule.action === "keep_local")) return "keep_local";
    if (findings.some((f) => f.rule.action === "redact")) return "redact";
    return null;
  }

  /**
   * Replaces every redact-rule match with a stable placeholder. The map is kept
   * by the run (token -> real value) and never leaves this machine.
   */
  redact(text: string, map: Record<string, string>): string {
    const reverse = new Map(Object.entries(map).map(([k, v]) => [v, k]));
    let result = text;
    for (const f of this.scan(text)) {
      if (f.rule.action !== "redact") continue;
      let token = reverse.get(f.match);
      if (!token) {
        const n = Object.keys(map).filter((k) => k.startsWith(`[${f.rule.id.toUpperCase()}_`)).length + 1;
        token = `[${f.rule.id.toUpperCase()}_${n}]`;
        map[token] = f.match;
        reverse.set(f.match, token);
      }
      result = result.split(f.match).join(token);
    }
    return result;
  }

  static restore(value: unknown, map: Record<string, string>): unknown {
    if (!Object.keys(map).length) return value;
    if (typeof value === "string") {
      let s = value;
      for (const [token, real] of Object.entries(map)) s = s.split(token).join(real);
      return s;
    }
    if (Array.isArray(value)) return value.map((v) => DataRules.restore(v, map));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, DataRules.restore(v, map)]));
    }
    return value;
  }
}
