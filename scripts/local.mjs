// Run the full pipeline locally (box network) and print the cut/timing-class structure.
import { SOURCES, listUrl, normalise, parseSubtitlesPath, selectCandidates } from '../src/sources.js';
import { decodeBytes, parseCues, profile } from '../src/subtitle.js';
import { rankCandidates } from '../src/rank.js';
const req = parseSubtitlesPath(process.argv[2]);
const lists = await Promise.all(Object.entries(SOURCES).map(async ([k, b]) => {
  try { const r = await fetch(listUrl(b, req), { headers: { 'User-Agent': 'Mozilla/5.0' } }); return normalise(k, (await r.json()).subtitles); } catch { return []; }
}));
const cands = selectCandidates(lists.flat(), req);
await Promise.all(cands.map(async (c) => {
  try { const r = await fetch(c.url, { headers: { 'User-Agent': 'Mozilla/5.0' } }); if (r.ok) c.profile = profile(parseCues(decodeBytes(await r.arrayBuffer()))); } catch { /* skip */ }
}));
const res = rankCandidates(cands);
console.log('chosen', res.chosen);
for (const c of cands) console.log(c.id, c.lang, c.source.padEnd(13), (c.release || '').slice(0, 45).padEnd(45), 'rel', c.rel, 'n', c.profile?.n, 'pivot', c.pivot?.id, 'off', c.offToPivot != null ? Math.round(c.offToPivot) : '-', 'ovl', c.link ? c.link.overlap.toFixed(2) : '-', 'drift', c.link ? Math.round(c.link.drift) : '-');
console.log('results', res.results.map((r) => [r.cand.id, r.shiftMs, r.exact]));
if (process.argv[3]) { const fs = await import('node:fs'); fs.writeFileSync(process.argv[3], JSON.stringify(cands.map((c) => ({ id: c.id, url: c.url, lang: c.lang, release: c.release, source: c.source })))); }
