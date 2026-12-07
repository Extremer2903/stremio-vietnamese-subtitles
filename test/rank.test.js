// Ground truth: offsets measured against the real audio (VAD) on 2026-11-21.
import test from 'node:test';
import assert from 'node:assert/strict';
import { align, isLinked } from '../src/align.js';
import { rankCandidates } from '../src/rank.js';
import { BB_FILE, DUNE_FILE, fixtureCandidate } from './helpers.js';

const BB = ['bb_ospro1.vtt', 'bb_ospro2.vtt', 'bb_ospro3.vtt', 'bb_ospro4.vtt', 'bb_ospro5.vtt', 'bb_vip1.srt', 'bb_vip2.srt', 'bb_vip3.srt'];
const DUNE = ['dune_ospro1.vtt', 'dune_ospro2.vtt', 'dune_ospro3.vtt', 'dune_ospro4.vtt', 'dune_subsense1.srt', 'dune_subsense2.srt', 'dune_subsense3.srt', 'dune_subsense4.srt', 'dune_subsense5.srt', 'dune_vip1.srt', 'dune_vip2.srt'];
// audio-measured shift each file needs (ms, + = subtitle is early); null = unusable
const BB_TRUTH = { 'bb_ospro1.vtt': 0, 'bb_ospro2.vtt': -850, 'bb_vip2.srt': -850, 'bb_vip3.srt': -940 };
const DUNE_TRUTH = { 'dune_ospro1.vtt': 0, 'dune_ospro3.vtt': 0, 'dune_subsense3.srt': 0, 'dune_vip1.srt': 0, 'dune_subsense4.srt': 600, 'dune_ospro4.vtt': 700, 'dune_ospro2.vtt': 1700, 'dune_subsense5.srt': -100 };

function check(files, filename, truth, bad, topExpected) {
  const res = rankCandidates(files.map((f) => fixtureCandidate(f, filename)));
  assert.ok(res.chosen, 'a timing was chosen');
  const passed = res.results.map((r) => r.cand.id);
  for (const b of bad) assert.ok(!passed.includes(b), `${b} must be rejected`);
  for (const r of res.results) {
    assert.ok(r.cand.id in truth, `${r.cand.id} passed but audio says it is unusable`);
    const residual = Math.abs((r.exact ? 0 : r.shiftMs) - truth[r.cand.id]);
    assert.ok(residual <= 250, `${r.cand.id}: residual ${residual} ms after correction`);
  }
  assert.ok(topExpected.includes(res.results[0].cand.id), `top result ${res.results[0].cand.id}`);
  assert.ok(res.results[0].exact);
  return res;
}

test('Breaking Bad S01E01 (NF playWEB): wrong episodes and broken VipTorrent rejected, Netflix sub first', () => {
  check(BB, BB_FILE, BB_TRUTH, ['bb_ospro3.vtt', 'bb_ospro4.vtt', 'bb_ospro5.vtt', 'bb_vip1.srt'], ['bb_ospro1.vtt']);
});

test('Dune 2021 (dith3r): other-cut CaveTeam files rejected, constant offsets corrected', () => {
  check(DUNE, DUNE_FILE, DUNE_TRUTH, ['dune_subsense1.srt', 'dune_subsense2.srt', 'dune_vip2.srt'], [
    'dune_ospro1.vtt', 'dune_ospro3.vtt', 'dune_subsense3.srt', 'dune_vip1.srt',
  ]);
});

test('single candidate cannot be cross-checked -> nothing returned', () => {
  const res = rankCandidates([fixtureCandidate('bb_ospro1.vtt', BB_FILE)]);
  assert.equal(res.chosen, null);
  assert.equal(res.results.length, 0);
});

test('no candidates -> empty, no throw', () => {
  assert.deepEqual(rankCandidates([]).results, []);
});

test('two copies of a wrong-episode file do not verify each other into a pass with the right one', () => {
  const res = rankCandidates(['bb_ospro1.vtt', 'bb_ospro2.vtt', 'bb_ospro3.vtt'].map((f) => fixtureCandidate(f, BB_FILE)));
  assert.ok(!res.results.some((r) => r.cand.id === 'bb_ospro3.vtt'));
});

test('alignment detects a synthetic constant shift and rejects drift', () => {
  const base = fixtureCandidate('dune_ospro1.vtt', DUNE_FILE).profile;
  const shifted = { ...base, starts: base.starts.map((s) => s + 1234), ends: base.ends.map((e) => e + 1234) };
  const r = align(shifted, base);
  assert.ok(Math.abs(r.offset + 1234) <= 20);
  assert.ok(isLinked(r));
  const stretched = { ...base, starts: base.starts.map((s) => s * 1.001), ends: base.ends.map((e) => e * 1.001) };
  assert.ok(!isLinked(align(stretched, base)), '0.1% speed difference (~8 s over 2h) is drift');
  assert.equal(align({ ...base, starts: [1], ends: [2] }, base), null);
});

test('Dune live candidate set (17 files incl. English refs and re-uploads): BluRay/HMAX-EVO timing wins', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { FIX } = await import('./helpers.js');
  const { decodeBytes, parseCues, profile } = await import('../src/subtitle.js');
  const { releaseScore } = await import('../src/release.js');
  const dir = path.join(FIX, 'dune_live');
  const cands = JSON.parse(fs.readFileSync(path.join(dir, 'candidates.json'), 'utf8')).map((c) => ({
    ...c,
    rel: c.source === 'VipTorrent' ? 0 : releaseScore(c.release, DUNE_FILE),
    hashMatch: false,
    profile: profile(parseCues(decodeBytes(fs.readFileSync(path.join(dir, `${c.id}.sub`))))),
  }));
  const res = rankCandidates(cands);
  const byRelease = (re) => res.results.find((r) => re.test(r.cand.release));
  // audio truth: FraMeSToR and HMAX EVO Vietnamese ~0 s, CMRG +0.7 s, Netflix +1.7 s
  assert.ok(byRelease(/FraMeSToR/).exact);
  assert.ok(byRelease(/2160p\.HMAX.*EVO/).exact);
  // CMRG and Netflix translations are re-uploaded on several sites; one copy of each is kept
  const byCues = (n) => res.results.filter((r) => Math.abs(r.cand.profile.n - n) <= 2);
  assert.equal(byCues(1002).length, 1);
  assert.ok(Math.abs(byCues(1002)[0].shiftMs - 700) <= 250, `CMRG shift ${byCues(1002)[0].shiftMs}`);
  assert.equal(byCues(1256).length, 1);
  assert.ok(Math.abs(byCues(1256)[0].shiftMs - 1700) <= 250);
  assert.ok(res.results[0].exact);
  assert.ok(!res.results.some((r) => /CaveTeam/.test(r.cand.release)));
});
