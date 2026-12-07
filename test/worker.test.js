// End-to-end tests of the Worker with mocked upstream addons (real subtitle fixtures).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker, { MANIFEST } from '../src/worker.js';
import { SOURCES, listUrl, parseSubtitlesPath } from '../src/sources.js';
import { parseCues, vietnameseRatio } from '../src/subtitle.js';
import { BB_FILE, DUNE_FILE, FIX, LABELS, memoryKV } from './helpers.js';

const ORIGIN = 'https://vi-subs.test';
const SUB_HOST = 'https://files.test/';

function osPro(files) {
  return files.map((f, i) => ({ id: `${i}|vie|${LABELS[f] || f}`, url: SUB_HOST + f, lang: 'vie' }));
}
function vip(files) {
  return files.map((f) => ({ id: f, url: SUB_HOST + f, lang: 'vie', label: 'whatever the filename is' }));
}
function subsense(files) {
  return files.map((f) => ({ id: f, url: SUB_HOST + f, lang: 'vie', label: `SubDL · vie · ${LABELS[f] || f}` }));
}

/** Install a fake global fetch; `routes` maps a source key to a list or a failure mode. */
function setup(routes, { selfBinding = true } = {}) {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push(url);
    for (const [key, base] of Object.entries(SOURCES)) {
      if (url.startsWith(`${base}/subtitles/`)) {
        const r = routes[key];
        if (r === 'timeout') return new Promise(() => {});
        if (r === 'throw') throw new Error('network down');
        if (typeof r === 'number') return new Response('err', { status: r });
        return Response.json({ subtitles: r || [] });
      }
    }
    if (url.startsWith(SUB_HOST)) {
      const f = path.join(FIX, url.slice(SUB_HOST.length));
      if (!fs.existsSync(f)) return new Response('nope', { status: 404 });
      return new Response(fs.readFileSync(f));
    }
    if (url.startsWith(ORIGIN)) return worker.fetch(new Request(url), env, ctx);
    throw new Error(`unexpected fetch ${url}`);
  };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const env = { SECRET: 'test-secret', CACHE: memoryKV() };
  if (selfBinding) env.SELF = { fetch: (u) => worker.fetch(new Request(u), env, ctx) };
  const call = async (p) => {
    const res = await worker.fetch(new Request(ORIGIN + p), env, ctx);
    return res;
  };
  return { env, ctx, call, calls, settle: () => Promise.allSettled(pending) };
}

const bbPath = `/subtitles/series/tt0903747:1:1/filename=${encodeURIComponent(BB_FILE)}&videoSize=3501001838&videoHash=1885771a8dcfc14b.json`;
const dunePath = `/subtitles/movie/tt1160419/filename=${encodeURIComponent(DUNE_FILE)}&videoSize=6287001471&videoHash=700396a5013277ea.json`;
const BB_ROUTES = {
  osPro: osPro(['bb_ospro1.vtt', 'bb_ospro2.vtt', 'bb_ospro3.vtt', 'bb_ospro4.vtt', 'bb_ospro5.vtt']),
  vipTorrent: vip(['bb_vip1.srt', 'bb_vip2.srt', 'bb_vip3.srt']),
  subSense: [],
  osV3: [],
};

test('manifest is a valid Stremio subtitles manifest with CORS', async () => {
  const { call } = setup({});
  const res = await call('/manifest.json');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const m = await res.json();
  assert.deepEqual(m, MANIFEST);
  assert.deepEqual(m.resources, ['subtitles']);
  assert.deepEqual(m.idPrefixes, ['tt']);
});

test('path parsing: series/movie, encoded colon, no extra, bad ids', () => {
  assert.equal(parseSubtitlesPath(bbPath).filename, BB_FILE);
  assert.equal(parseSubtitlesPath(bbPath).episode, 1);
  assert.equal(parseSubtitlesPath('/subtitles/series/tt0903747%3A2%3A3.json').season, 2);
  assert.equal(parseSubtitlesPath('/subtitles/movie/tt1160419.json').videoHash, '');
  assert.equal(parseSubtitlesPath('/subtitles/movie/kitsu:1.json'), null);
  assert.equal(parseSubtitlesPath('/subtitles/movie/tt1/filename=a+b%2Bc.mkv.json').filename, 'a b+c.mkv');
  const u = listUrl('https://x', parseSubtitlesPath(bbPath));
  assert.ok(u.includes('/tt0903747:1:1/filename=Breaking.Bad.S01E01'));
});

test('series BB S01E01: only verified files, Netflix exact first, others corrected, VTT valid', async () => {
  const t = setup(BB_ROUTES);
  const body = await (await t.call(bbPath)).json();
  assert.ok(body.subtitles.length >= 2);
  const top = body.subtitles[0];
  assert.equal(top.lang, 'vie');
  assert.match(top.label, /^VI ✓ khớp · OpenSubtitles · .*(NF|Netflix)/);
  assert.ok(body.subtitles.slice(1).every((s) => /đã chỉnh −0\.[89]\ds/.test(s.label)), JSON.stringify(body.subtitles.map((s) => s.label)));
  for (const s of body.subtitles) {
    const res = await fetch(s.url);
    assert.equal(res.headers.get('content-type'), 'text/vtt; charset=utf-8');
    const text = await res.text();
    assert.ok(text.startsWith('WEBVTT'));
    const cues = parseCues(text);
    assert.ok(cues.length > 300 && vietnameseRatio(cues) > 0.1);
  }
  await t.settle();
  // second identical request is served from the result cache without touching sources
  const before = t.calls.length;
  const again = await (await t.call(bbPath)).json();
  assert.deepEqual(again.subtitles, body.subtitles);
  assert.equal(t.calls.length, before);
});

test('track ids are unique per file+shift and differ across titles (Stremio dedupes/remembers by id)', async () => {
  const t = setup(BB_ROUTES);
  const bb = await (await t.call(bbPath)).json();
  const t2 = setup({
    osPro: osPro(['dune_ospro1.vtt', 'dune_ospro2.vtt', 'dune_ospro3.vtt', 'dune_ospro4.vtt']),
    subSense: subsense(['dune_subsense3.srt', 'dune_subsense4.srt', 'dune_subsense5.srt']),
    vipTorrent: vip(['dune_vip1.srt']),
    osV3: [],
  });
  const dune = await (await t2.call(dunePath)).json();
  const ids = [...bb.subtitles, ...dune.subtitles].map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^visubs-[0-9a-f]{16}$/.test(id)));
});

test('movie Dune: CaveTeam (other cut) dropped; works without service binding too', async () => {
  const t = setup(
    {
      osPro: osPro(['dune_ospro1.vtt', 'dune_ospro2.vtt', 'dune_ospro3.vtt', 'dune_ospro4.vtt']),
      subSense: subsense(['dune_subsense1.srt', 'dune_subsense2.srt', 'dune_subsense3.srt', 'dune_subsense4.srt', 'dune_subsense5.srt']),
      vipTorrent: vip(['dune_vip1.srt', 'dune_vip2.srt']),
      osV3: [],
    },
    { selfBinding: false },
  );
  const body = await (await t.call(dunePath)).json();
  const urls = body.subtitles.map((s) => s.url);
  assert.ok(body.subtitles.length >= 4);
  assert.match(body.subtitles[0].label, /^VI ✓ khớp/);
  for (const bad of ['dune_subsense1', 'dune_subsense2', 'dune_vip2']) {
    assert.ok(!body.subtitles.some((s) => s.id.includes(bad)) && !urls.some((u) => u.includes(bad)));
  }
});

test('no candidates anywhere -> empty list', async () => {
  const t = setup({ osPro: [], subSense: [], vipTorrent: [], osV3: [] });
  const body = await (await t.call('/subtitles/movie/tt0000001.json')).json();
  assert.deepEqual(body.subtitles, []);
});

test('sources down (500, network error) -> still answers from the healthy ones', async () => {
  const t = setup({ ...BB_ROUTES, subSense: 503, osV3: 'throw' });
  const res = await t.call(bbPath);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.subtitles.length >= 2);
});

test('every source down -> empty list, never an error for the player', async () => {
  const t = setup({ osPro: 429, subSense: 'throw', vipTorrent: 500, osV3: 502 });
  const res = await t.call(bbPath);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).subtitles, []);
});

test('no hash / no filename extra -> still verified by consensus', async () => {
  const t = setup(BB_ROUTES);
  const body = await (await t.call('/subtitles/series/tt0903747:1:1.json')).json();
  assert.ok(body.subtitles.length >= 2);
  assert.ok(body.subtitles.every((s) => s.lang === 'vie'));
});

test('source timeout: request returns within the time budget', { timeout: 20000 }, async () => {
  const t = setup({ ...BB_ROUTES, subSense: 'timeout' });
  const t0 = Date.now();
  const body = await (await t.call(bbPath)).json();
  assert.ok(Date.now() - t0 < 6000);
  assert.ok(body.subtitles.length >= 2);
});

test('stale list cache is used when the source starts failing', async () => {
  const t = setup(BB_ROUTES);
  await t.call(bbPath);
  await t.settle();
  // expire result + fresh-list caches, keep stale copies
  for (const [k, v] of t.env.CACHE.store) {
    if (k.startsWith('r:')) t.env.CACHE.store.delete(k);
    if (k.startsWith('l:')) t.env.CACHE.store.set(k, JSON.stringify({ ...JSON.parse(v), ts: 0 }));
  }
  globalThis.fetch = ((orig) => async (u) => (String(u.url || u).startsWith(SOURCES.osPro) ? new Response('', { status: 429 }) : orig(u)))(globalThis.fetch);
  const body = await (await t.call(bbPath)).json();
  assert.match(body.subtitles[0].label, /OpenSubtitles/);
});

test('tampered tokens are rejected', async () => {
  const t = setup(BB_ROUTES);
  const body = await (await t.call(bbPath)).json();
  const u = new URL(body.subtitles[0].url);
  const bad = u.pathname.replace(/\/s\/(.)/, (m, c) => `/s/${c === 'A' ? 'B' : 'A'}`);
  assert.equal((await t.call(bad)).status, 403);
  assert.equal((await t.call('/a/garbage')).status, 403);
  assert.equal((await t.call('/nothing')).status, 404);
  assert.deepEqual(await (await t.call('/subtitles/series/kitsu:1:1.json')).json(), { subtitles: [] });
});
