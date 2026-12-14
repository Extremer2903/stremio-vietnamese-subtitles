// Worker routes and the whole pipeline on generated subtitles (no private fixtures needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { MANIFEST } from '../src/worker.js';
import { SOURCES, listUrl, parseSubtitlesPath } from '../src/sources.js';
import { safeEqual, signToken, verifyToken } from '../src/util.js';
import { memoryKV } from './helpers-kv.js';

const ORIGIN = 'https://vi-subs.test';
const SUB_HOST = 'https://files.test/';
const LINES = ['Xin chào anh', 'Đi thôi nào', 'Tôi không biết', 'Chúng ta về nhà', 'Cẩn thận đấy', 'Được rồi', 'Cảm ơn em'];

/**
 * An SRT of n cues with irregular gaps (like real dialogue), shifted by shiftMs. `dropEvery` leaves
 * out every k-th cue, so two files share one timing but are independent translations.
 */
function srt(n, shiftMs = 0, variant = 0, dropEvery = 0) {
  let t = 5000;
  const out = [];
  for (let i = 0; i < n; i++) {
    t += 1500 + ((i * 7919) % 2900);
    const s = t + shiftMs;
    const e = s + 1200 + ((i * 31) % 800);
    const f = (ms) => {
      const p = (x, w = 2) => String(x).padStart(w, '0');
      return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
    };
    if (dropEvery && i % dropEvery === dropEvery - 1) continue;
    out.push(String(i + 1), `${f(s)} --> ${f(e)}`, `${LINES[(i + variant) % LINES.length]} ${i}`, '');
  }
  return out.join('\n');
}

function setup(files, envExtra = {}) {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push(url);
    if (url.startsWith(`${SOURCES.osV3}/subtitles/`)) {
      return Response.json({ subtitles: Object.keys(files).map((f) => ({ id: f, url: SUB_HOST + f, lang: 'vie' })) });
    }
    for (const base of Object.values(SOURCES)) if (url.startsWith(`${base}/subtitles/`)) return Response.json({ subtitles: [] });
    if (url.startsWith(SUB_HOST)) {
      const body = files[url.slice(SUB_HOST.length)];
      return body ? new Response(body) : new Response('nope', { status: 404 });
    }
    if (url.startsWith(ORIGIN)) return worker.fetch(new Request(url), env, ctx);
    throw new Error(`unexpected fetch ${url}`);
  };
  const ctx = { waitUntil: () => {} };
  const env = { SECRET: 'test-secret', CACHE: memoryKV(), ...envExtra };
  const call = (p) => worker.fetch(new Request(ORIGIN + p), env, ctx);
  return { env, call, calls };
}

test('manifest, health and unknown paths', async () => {
  const { call } = setup({});
  assert.deepEqual(await (await call('/manifest.json')).json(), MANIFEST);
  assert.equal((await call('/health')).status, 200);
  assert.equal((await call('/nope')).status, 404);
  assert.deepEqual((await (await call('/subtitles/movie/kitsu:1.json')).json()).subtitles, []);
});

test('missing SECRET: health says so and subtitles answer an empty list', async () => {
  const { call } = setup({}, { SECRET: undefined });
  const h = await call('/health');
  assert.equal(h.status, 503);
  assert.equal((await h.json()).error, 'SECRET not set');
  const r = await (await call('/subtitles/movie/tt1160419.json')).json();
  assert.deepEqual(r.subtitles, []);
  assert.equal(r.error, 'SECRET not set');
});

test('path parsing accepts only Stremio shapes, so nothing odd reaches upstream URLs', () => {
  assert.equal(parseSubtitlesPath('/subtitles/movie%2F..%2F..%2Fx/tt123.json'), null);
  assert.equal(parseSubtitlesPath('/subtitles/series/tt123%3A1%3A1%2F..%2F..%2Fmanifest.json'), null);
  assert.equal(parseSubtitlesPath('/subtitles/channel/tt123.json'), null);
  assert.equal(parseSubtitlesPath('/subtitles/series/tt123:1.json'), null);
  const req = parseSubtitlesPath('/subtitles/series/tt0903747%3A2%3A3/filename=a%2Fb.mkv.json');
  assert.deepEqual([req.season, req.episode, req.filename], [2, 3, 'a/b.mkv']);
  assert.equal(listUrl('https://x', req), 'https://x/subtitles/series/tt0903747:2:3/filename=a%2Fb.mkv.json');
});

test('tokens: signed, tamper-proof, refused without a secret', async () => {
  const t = await signToken('k', { u: 'https://a/b.srt', s: 0 });
  assert.deepEqual(await verifyToken('k', t), { u: 'https://a/b.srt', s: 0 });
  assert.equal(await verifyToken('other', t), null);
  assert.equal(await verifyToken('k', t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A')), null);
  assert.equal(await verifyToken('', t), null);
  assert.equal(await verifyToken(undefined, t), null);
  assert.ok(safeEqual('abc', 'abc'));
  assert.ok(!safeEqual('abc', 'abd'));
  assert.ok(!safeEqual('abc', 'abcd'));
  const { call } = setup({});
  assert.equal((await call('/s/bad.token.vtt')).status, 403);
  assert.equal((await call('/a/bad.token')).status, 403);
});

test('pipeline: independent files that agree are returned; one 3 s late is shifted back', async () => {
  const files = { 'a.srt': srt(120), 'b.srt': srt(120, 0, 1, 10), 'c.srt': srt(120, 3000, 2, 7) };
  const { call } = setup(files);
  const body = await (await call('/subtitles/movie/tt1160419.json')).json();
  assert.equal(body.subtitles.length, 3);
  assert.ok(body.subtitles.every((s) => s.lang === 'vie' && s.url.startsWith(`${ORIGIN}/s/`)));
  const shifted = body.subtitles.find((s) => /đã chỉnh −3\.00s/.test(s.label));
  assert.ok(shifted, JSON.stringify(body.subtitles.map((s) => s.label)));
  const vtt = await (await call(new URL(shifted.url).pathname)).text();
  assert.ok(vtt.startsWith('WEBVTT'));
  const first = /(\d\d:\d\d:\d\d\.\d{3}) -->/.exec(vtt)[1];
  const plain = /(\d\d:\d\d:\d\d\.\d{3}) -->/.exec(await (await call(new URL(body.subtitles.find((s) => s !== shifted).url).pathname)).text())[1];
  assert.equal(first, plain, 'the late file now starts with the others');
});

test('a single file is never returned (it cannot be cross-checked)', async () => {
  const { call } = setup({ 'a.srt': srt(120) });
  assert.deepEqual((await (await call('/subtitles/movie/tt1160419.json')).json()).subtitles, []);
});

test('copies of one subtitle count as one vote', async () => {
  const { call } = setup({ 'a.srt': srt(120), 'a-copy.srt': srt(120, 0, 1) });
  assert.deepEqual((await (await call('/subtitles/movie/tt1160419.json')).json()).subtitles, []);
});

test('debug output needs DEBUG_KEY, never the signing SECRET', async () => {
  const files = { 'a.srt': srt(80), 'b.srt': srt(80, 0, 1, 10) };
  let { call } = setup(files);
  assert.equal((await (await call('/subtitles/movie/tt1.json?debug=test-secret')).json()).debug, undefined);
  ({ call } = setup(files, { DEBUG_KEY: 'dbg' }));
  assert.equal((await (await call('/subtitles/movie/tt2.json?debug=wrong')).json()).debug, undefined);
  assert.ok((await (await call('/subtitles/movie/tt3.json?debug=dbg')).json()).debug);
});
