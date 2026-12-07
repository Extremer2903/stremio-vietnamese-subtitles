// Choose the timing that matches the playing file and verify every candidate against it.
import { align, isLinked } from './align.js';

const EXACT_MS = 200;
const ROUGH_DRIFT_MS = 400;
const CLASS_TOL_MS = 200;
const MAX_PIVOTS = 6;

// Re-timed or re-uploaded copies of one subtitle (same cue count, same timing class) are one
// vote, not several: copies spread across sites must not outvote independent subtitles.
function isDuplicate(x, y) {
  if (x.profile.key === y.profile.key) return true;
  return Math.abs(x.profile.n - y.profile.n) <= 2 && Math.abs(x.offToPivot - y.offToPivot) <= CLASS_TOL_MS;
}

function median(values) {
  const v = [...values].sort((p, q) => p - q);
  return v[v.length >> 1];
}

/** Group a cut's members into timing classes (offsets within CLASS_TOL_MS of each other). */
function timingClasses(members) {
  const sorted = [...members].sort((p, q) => p.offToPivot - q.offToPivot);
  const classes = [];
  for (const m of sorted) {
    const last = classes[classes.length - 1];
    if (last && m.offToPivot - last.members[0].offToPivot <= CLASS_TOL_MS) last.members.push(m);
    else classes.push({ members: [m] });
  }
  for (const c of classes) {
    c.centre = median(c.members.map((m) => m.offToPivot));
    const distinct = [];
    for (const m of c.members) if (!distinct.some((d) => isDuplicate(d, m))) distinct.push(m);
    c.distinct = distinct.length;
    c.hash = c.members.some((m) => m.hashMatch);
    c.score = distinct.reduce((sum, m) => sum + (m.lang === 'vie' ? 2 : 1) + Math.max(0, m.rel) / 2.5, 0);
  }
  return classes;
}

/**
 * candidates: [{id, lang, source, release, rel, hashMatch, profile}]
 * Returns {chosen, results:[{cand, shiftMs, exact, link}], dropped:[{cand, reason}]}.
 */
export function rankCandidates(candidates) {
  const dropped = [];
  const usable = [];
  for (const c of candidates) {
    const p = c.profile;
    if (!p || p.n < 50) dropped.push({ cand: c, reason: 'unparsable or too short' });
    else if (c.lang === 'vie' && p.viRatio < 0.03) dropped.push({ cand: c, reason: 'not Vietnamese text' });
    else if (c.lang !== 'vie' && p.viRatio > 0.02) dropped.push({ cand: c, reason: 'reference is not English' });
    else usable.push(c);
  }
  usable.sort((x, y) => Number(y.hashMatch) - Number(x.hashMatch) || y.rel - x.rel || y.profile.n - x.profile.n);

  // Greedy clustering into "cuts": items that share one timeline up to a constant offset.
  const pivots = [];
  for (const c of usable) {
    let placed = false;
    for (const p of pivots) {
      const r = align(c.profile, p.profile);
      if (isLinked(r)) {
        Object.assign(c, { pivot: p, offToPivot: r.offset, link: r });
        p.cut.push(c);
        placed = true;
        break;
      }
    }
    if (!placed) {
      if (pivots.length >= MAX_PIVOTS) {
        dropped.push({ cand: c, reason: 'no consistent timing with other subtitles' });
        continue;
      }
      Object.assign(c, { pivot: c, offToPivot: 0, link: null, cut: [c] });
      pivots.push(c);
    }
  }

  // A cut is verified when at least two independent subtitles (or an exact hash match)
  // agree on it: this rules out wrong episodes/films and other edits. Inside the
  // verified cuts, the timing class with the strongest release-name evidence and
  // the most independent votes wins.
  let best = null;
  for (const p of pivots) {
    const classes = timingClasses(p.cut);
    const distinctInCut = classes.reduce((n, c) => n + c.distinct, 0);
    const verified = classes.some((c) => c.hash) || distinctInCut >= 2;
    if (!verified) continue;
    for (const cls of classes) {
      const better = !best || cls.score - best.cls.score || Number(cls.hash) - Number(best.cls.hash);
      if (best === null || better > 0) best = { pivot: p, cls };
    }
  }
  if (!best) {
    for (const c of usable) dropped.push({ cand: c, reason: 'timing could not be cross-checked' });
    return { chosen: null, results: [], dropped };
  }

  const results = [];
  for (const p of pivots) {
    for (const c of p.cut) {
      if (p !== best.pivot) {
        dropped.push({ cand: c, reason: 'different cut / wrong episode or film' });
        continue;
      }
      if (c.lang !== 'vie') continue;
      const shiftMs = Math.round(c.offToPivot - best.cls.centre);
      const rough = (c.link?.drift ?? 0) > ROUGH_DRIFT_MS;
      results.push({ cand: c, shiftMs, exact: !rough && Math.abs(shiftMs) <= EXACT_MS, rough });
    }
  }

  // Keep one copy of each translation: the one needing the smallest correction.
  results.sort((x, y) => Math.abs(x.shiftMs) - Math.abs(y.shiftMs) || y.cand.rel - x.cand.rel);
  const unique = [];
  for (const r of results) {
    if (unique.some((u) => u.cand.profile.key === r.cand.profile.key || isDuplicate(u.cand, r.cand))) {
      dropped.push({ cand: r.cand, reason: 'duplicate of a better-timed copy' });
    } else unique.push(r);
  }
  unique.sort(
    (x, y) =>
      Number(y.exact) - Number(x.exact) ||
      Number(x.rough) - Number(y.rough) ||
      Number(y.cand.hashMatch) - Number(x.cand.hashMatch) ||
      y.cand.rel - x.cand.rel ||
      Math.abs(x.shiftMs) - Math.abs(y.shiftMs),
  );
  return {
    chosen: { centre: best.cls.centre, distinct: best.cls.distinct, score: best.cls.score, pivot: best.pivot.id },
    results: unique,
    dropped,
  };
}
