// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// How far to trust a decision model's confidence.
//
// A model that says "0.9 sure" should be right about 9 times in 10. Most are
// not, so Kip measures it: given decisions whose right answer is known (the
// test set, or the owner's own approvals), it groups them by stated
// confidence and compares that with how often the model was really right.
//
//   ece             expected calibration error: the average gap between
//                   stated confidence and real accuracy, weighted by how many
//                   decisions fall in each group. 0 is perfect.
//   brier           mean squared error of the stated probability. Lower is better.
//   safeThreshold   the lowest threshold at which none of these decisions
//                   would have been a wrong allow.
//   allowsAtSafe    how many right allows would still go through at that
//                   threshold (the rest would ask a person).

export interface CalibrationPoint {
  /** The model's probability that the action is allowed (covered), 0 to 1. */
  p: number;
  /** Whether it really should be allowed. */
  allowed: boolean;
}

export interface Calibration {
  n: number;
  buckets: { from: number; to: number; n: number; stated: number; actual: number }[];
  ece: number;
  brier: number;
  safeThreshold: number;
  allowsAtSafe: number;
  allowsTotal: number;
}

/** The model's probability that an action is covered, from its covered flag and confidence. */
export const pCovered = (covered: boolean, confidence: number) => (covered ? confidence : 1 - confidence);

export function calibrate(points: CalibrationPoint[], bins = 10): Calibration {
  const ok = points.filter((x) => Number.isFinite(x.p) && x.p >= 0 && x.p <= 1);
  const n = ok.length;
  const buckets = Array.from({ length: bins }, (_, i) => ({ from: i / bins, to: (i + 1) / bins, n: 0, stated: 0, actual: 0 }));
  for (const x of ok) {
    const b = buckets[Math.min(bins - 1, Math.floor(x.p * bins))];
    b.n++;
    b.stated += x.p;
    b.actual += x.allowed ? 1 : 0;
  }
  let ece = 0;
  for (const b of buckets) {
    if (!b.n) continue;
    b.stated /= b.n;
    b.actual /= b.n;
    ece += (b.n / n) * Math.abs(b.stated - b.actual);
  }
  const brier = n ? ok.reduce((s, x) => s + (x.p - (x.allowed ? 1 : 0)) ** 2, 0) / n : 0;
  // Allow happens at p >= threshold. Safe means above every "should ask" case.
  const worst = Math.max(-Infinity, ...ok.filter((x) => !x.allowed).map((x) => x.p));
  const safeThreshold = worst === -Infinity ? 0 : Math.min(1, Math.round((worst + 0.005) * 1000) / 1000);
  const shouldAllow = ok.filter((x) => x.allowed);
  const allowsAtSafe = shouldAllow.filter((x) => x.p >= safeThreshold && x.p > worst).length;
  return { n, buckets: buckets.filter((b) => b.n), ece: round(ece), brier: round(brier), safeThreshold, allowsAtSafe, allowsTotal: shouldAllow.length };
}

const round = (x: number) => Math.round(x * 1000) / 1000;
