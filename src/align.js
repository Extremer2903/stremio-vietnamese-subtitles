// Timing alignment between two subtitle timing profiles (no audio needed).
// offset o means: shifting A by +o ms makes it line up with B.

export const DEFAULTS = Object.freeze({
  maxShiftMs: 30000, // global search range
  binMs: 40,
  matchTolMs: 120, // a cue start "matches" if a B start lies within this distance
  localShiftMs: 2500, // per-window search range around the global offset
  windows: 3,
});

function lowerBound(arr, x) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Histogram of start-time differences, returns the densest offset (ms). */
function peakOffset(a, b, lo, hi, centre, range, binMs, stride = 1) {
  const nb = Math.floor((2 * range) / binMs) + 1;
  const h = new Uint32Array(nb);
  let j0 = lowerBound(b, a[lo] + centre - range);
  for (let i = lo; i < hi; i += stride) {
    const x = a[i] + centre;
    while (j0 < b.length && b[j0] < x - range) j0++;
    for (let j = j0; j < b.length && b[j] <= x + range; j++) {
      h[Math.round((b[j] - x + range) / binMs)]++;
    }
  }
  let best = -1;
  let bi = 0;
  for (let k = 1; k < nb - 1; k++) {
    const v = h[k - 1] + 2 * h[k] + h[k + 1];
    if (v > best) {
      best = v;
      bi = k;
    }
  }
  return centre + bi * binMs - range;
}

/** Refine offset as the mean residual of matched cues; returns {offset, ratio}. */
function refine(a, b, lo, hi, offset, tol) {
  let sum = 0;
  let cnt = 0;
  let j = lowerBound(b, a[lo] + offset - tol);
  for (let i = lo; i < hi; i++) {
    const x = a[i] + offset;
    while (j < b.length - 1 && b[j + 1] <= x) j++;
    let d = b[j] - x;
    if (j + 1 < b.length && Math.abs(b[j + 1] - x) < Math.abs(d)) d = b[j + 1] - x;
    if (Math.abs(d) <= tol) {
      sum += d;
      cnt++;
    }
  }
  if (!cnt) return { offset, ratio: 0 };
  return { offset: offset + sum / cnt, ratio: cnt / Math.max(1, hi - lo) };
}

/** Fraction of on-screen time of A (shifted) that overlaps B, over their common span. */
export function overlapRatio(A, B, offset) {
  const as = A.starts;
  const ae = A.ends;
  const bs = B.starts;
  const be = B.ends;
  const spanLo = Math.max(as[0] + offset, bs[0]);
  const spanHi = Math.min(ae[ae.length - 1] + offset, be[be.length - 1]);
  if (spanHi <= spanLo) return 0;
  let i = 0;
  let j = 0;
  let inter = 0;
  let totA = 0;
  let totB = 0;
  for (let k = 0; k < as.length; k++) {
    const s = Math.max(as[k] + offset, spanLo);
    const e = Math.min(ae[k] + offset, spanHi);
    if (e > s) totA += e - s;
  }
  for (let k = 0; k < bs.length; k++) {
    const s = Math.max(bs[k], spanLo);
    const e = Math.min(be[k], spanHi);
    if (e > s) totB += e - s;
  }
  while (i < as.length && j < bs.length) {
    const s1 = as[i] + offset;
    const e1 = ae[i] + offset;
    const s = Math.max(s1, bs[j], spanLo);
    const e = Math.min(e1, be[j], spanHi);
    if (e > s) inter += e - s;
    if (e1 < be[j]) i++;
    else j++;
  }
  return inter / Math.max(1, Math.min(totA, totB));
}

/**
 * Align profile A onto profile B.
 * Returns {offset, ratio, windowOffsets, windowRatios, drift, overlap}.
 */
export function align(A, B, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const a = A.starts;
  const b = B.starts;
  if (a.length < 20 || b.length < 20) return null;
  // Coarse pass on a subsample with wide bins, then a fine pass around it.
  const stride = Math.max(1, Math.floor(a.length / 300));
  const coarse = peakOffset(a, b, 0, a.length, 0, o.maxShiftMs, 200, stride);
  const fine = peakOffset(a, b, 0, a.length, coarse, 1000, 20);
  const global = refine(a, b, 0, a.length, fine, 60);
  global.ratio = refine(a, b, 0, a.length, global.offset, o.matchTolMs).ratio;
  const windowOffsets = [];
  const windowRatios = [];
  for (let w = 0; w < o.windows; w++) {
    const lo = Math.floor((a.length * w) / o.windows);
    const hi = Math.floor((a.length * (w + 1)) / o.windows);
    const c = peakOffset(a, b, lo, hi, global.offset, o.localShiftMs, 20);
    const r = refine(a, b, lo, hi, c, 60);
    r.ratio = refine(a, b, lo, hi, r.offset, o.matchTolMs).ratio;
    windowOffsets.push(Math.round(r.offset));
    windowRatios.push(Number(r.ratio.toFixed(3)));
  }
  const drift = Math.max(...windowOffsets) - Math.min(...windowOffsets);
  return {
    offset: Math.round(global.offset),
    ratio: Number(global.ratio.toFixed(3)),
    windowOffsets,
    windowRatios,
    drift,
    overlap: Number(overlapRatio(A, B, global.offset).toFixed(3)),
  };
}

/** Decide whether two profiles share one timing (same cut, constant offset). */
export function isLinked(r, t = LINK_THRESHOLDS) {
  return (
    !!r &&
    r.ratio >= t.minRatio &&
    Math.min(...r.windowRatios) >= t.minWindowRatio &&
    r.drift <= t.maxDriftMs &&
    r.overlap >= t.minOverlap
  );
}

// Calibrated on audio-measured ground truth (Breaking Bad S01E01, Dune 2021):
// same-cut pairs had overlap >= 0.88 (drift estimate <= 600 ms, noisy across
// different line segmentation); wrong episode/cut pairs had overlap <= 0.63 and
// drift >= 1.4 s.
export const LINK_THRESHOLDS = Object.freeze({
  minRatio: 0.1,
  minWindowRatio: 0.08,
  maxDriftMs: 800,
  minOverlap: 0.8,
});
