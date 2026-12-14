// Stremio subtitle addon: Vietnamese subtitles verified against the playing release.
import { decodeBytes, parseCues, profile, toVtt } from './subtitle.js';
import { rankCandidates } from './rank.js';
import { SOURCES, listUrl, normalise, parseSubtitlesPath, selectCandidates } from './sources.js';
import { fetchWithTimeout, safeEqual, sha1Hex, signToken, sleep, verifyToken } from './util.js';

export const VERSION = '1.0.3';
const UA = { 'User-Agent': 'Mozilla/5.0 (vi-subs Stremio addon)' };
const LIST_TIMEOUT_MS = 4000;
const SUB_TIMEOUT_MS = 5000;
const DEADLINE_MS = 9000;
const TTL = { list: 6 * 3600, listStale: 3 * 86400, profile: 14 * 86400, fail: 600, result: 12 * 3600, partial: 300 };

export const MANIFEST = {
  id: 'community.minh.vi-subs',
  version: VERSION,
  name: 'VI Khớp Giờ',
  description:
    'Phụ đề tiếng Việt đã kiểm khớp giờ theo đúng bản phim đang phát. Gom từ OpenSubtitles, SubSense, VipTorrent; loại bản sai tập/sai bản, tự chỉnh lệch giờ cố định.',
  resources: ['subtitles'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [],
  behaviorHints: { configurable: false, configurationRequired: false },
};

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

function json(body, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `max-age=${maxAge}` },
  });
}

async function kvGet(env, key) {
  try {
    return env.CACHE ? await env.CACHE.get(key, 'json') : null;
  } catch {
    return null;
  }
}

async function kvPut(env, key, value, ttl) {
  try {
    if (env.CACHE) await env.CACHE.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttl) });
  } catch {
    // free-tier write limits: caching is best effort
  }
}

/** Fetch one addon list, falling back to a stale cached copy when the source fails. */
async function getList(env, ctx, source, req, fetcher) {
  const url = listUrl(SOURCES[source], req);
  const key = `l:${source}:${await sha1Hex(url)}`;
  const cached = await kvGet(env, key);
  if (cached && Date.now() - cached.ts < TTL.list * 1000) return { items: cached.items, status: 'cache' };
  const res = await fetchWithTimeout(fetcher, url, LIST_TIMEOUT_MS, { headers: UA });
  if (res && res.ok) {
    try {
      const data = await res.json();
      const items = normalise(source, data.subtitles);
      ctx.waitUntil(kvPut(env, key, { ts: Date.now(), items }, TTL.listStale));
      return { items, status: 'ok' };
    } catch {
      // fall through to stale copy
    }
  }
  if (cached) return { items: cached.items, status: 'stale' };
  return { items: [], status: res ? `http ${res.status}` : 'timeout' };
}

/** Download + parse one subtitle into a timing profile (runs in its own invocation). */
async function analyse(env, url, fetcher) {
  const key = `p:${await sha1Hex(url)}`;
  const cached = await kvGet(env, key);
  if (cached) return cached;
  const res = await fetchWithTimeout(fetcher, url, SUB_TIMEOUT_MS, { headers: UA });
  let out;
  if (!res || !res.ok) out = { ok: false, error: res ? `http ${res.status}` : 'timeout' };
  else {
    const cues = parseCues(decodeBytes(await res.arrayBuffer()));
    out = { ok: true, ...profile(cues) };
  }
  await kvPut(env, key, out, out.ok ? TTL.profile : TTL.fail);
  return out;
}

function label(r) {
  const c = r.cand;
  let what;
  if (r.exact) what = 'khớp';
  else if (Math.abs(r.shiftMs) <= 200) what = 'khớp ≈'; // small but non-constant differences
  else what = `đã chỉnh ${r.shiftMs > 0 ? '+' : '−'}${(Math.abs(r.shiftMs) / 1000).toFixed(2)}s${r.rough ? ' ≈' : ''}`;
  const rel = c.release ? ` · ${c.release.slice(0, 60)}` : '';
  return `VI ✓ ${what} · ${c.source}${rel}`;
}

async function handleSubtitles(request, env, ctx, req) {
  const started = Date.now();
  const resultKey = `r:${VERSION}:${await sha1Hex([req.type, req.id, req.filename, req.videoSize, req.videoHash].join('|'))}`;
  // Debug output by a separate DEBUG_KEY, so the signing SECRET never has to appear in a URL.
  const debugParam = new URL(request.url).searchParams.get('debug');
  const debug = env.DEBUG === '1' || (!!env.DEBUG_KEY && !!debugParam && safeEqual(debugParam, env.DEBUG_KEY));
  const cached = debug ? null : await kvGet(env, resultKey);
  if (cached) return json(cached, 200, 3600);

  const fetcher = (u, init) => fetch(u, init);
  const lists = await Promise.all(Object.keys(SOURCES).map((s) => getList(env, ctx, s, req, fetcher)));
  const candidates = selectCandidates(
    lists.flatMap((l) => l.items),
    req,
  );

  // Each subtitle is parsed in its own Worker invocation (own CPU budget) via a self service binding.
  const origin = new URL(request.url).origin;
  const remaining = () => DEADLINE_MS - (Date.now() - started);
  let complete = true;
  const jobs = candidates.map(async (c) => {
    const token = await signToken(env.SECRET, { u: c.url });
    const call = env.SELF
      ? env.SELF.fetch(`${origin}/a/${token}`)
      : fetch(`${origin}/a/${token}`);
    try {
      const res = await call;
      c.profile = res.ok ? await res.json() : null;
      c.error = res.ok ? c.profile?.error : `analyse http ${res.status}`;
    } catch (err) {
      c.error = String(err?.message || err);
    }
    if (c.profile && !c.profile.ok) c.profile = null;
  });
  const all = Promise.allSettled(jobs);
  const finished = await Promise.race([all.then(() => true), sleep(Math.max(500, remaining()), false)]);
  if (!finished) {
    complete = false;
    ctx.waitUntil(all); // keep warming the per-subtitle cache for the next request
  }

  const ready = candidates.filter((c) => c.profile);
  const ranked = rankCandidates(ready);
  const subtitles = [];
  for (const r of ranked.results) {
    const token = await signToken(env.SECRET, { u: r.cand.url, s: r.exact ? 0 : r.shiftMs });
    // Globally unique, stable id: Stremio dedupes and remembers tracks by id across addons and titles.
    const id = `visubs-${(await sha1Hex(`${r.cand.url}|${r.exact ? 0 : r.shiftMs}`)).slice(0, 16)}`;
    subtitles.push({ id, url: `${origin}/s/${token}.vtt`, lang: 'vie', label: label(r) });
  }
  const body = { subtitles, cacheMaxAge: complete ? 3600 : 60 };
  const allSourcesOk = lists.every((l) => l.status === 'ok' || l.status === 'cache');
  const ttl = complete && allSourcesOk && subtitles.length ? TTL.result : TTL.partial;
  ctx.waitUntil(kvPut(env, resultKey, body, ttl));
  if (debug) {
    body.debug = {
      ms: Date.now() - started,
      complete,
      lists: lists.map((l, i) => ({ source: Object.keys(SOURCES)[i], status: l.status, n: l.items.length })),
      chosen: ranked.chosen,
      results: ranked.results.map((r) => ({ id: r.cand.id, url: r.cand.url, shiftMs: r.shiftMs, exact: r.exact, rough: r.rough, label: label(r) })),
      dropped: ranked.dropped.map((d) => ({ id: d.cand.id, source: d.cand.source, release: d.cand.release, reason: d.reason })),
      failed: candidates.filter((c) => !c.profile).map((c) => ({ id: c.id, source: c.source, release: c.release, error: c.error || 'pending' })),
      candidates: candidates.map((c) => ({ id: c.id, lang: c.lang, source: c.source, release: c.release, rel: c.rel, n: c.profile?.n, vi: c.profile?.viRatio })),
    };
  }
  return json(body, 200, complete ? 3600 : 60);
}

async function handleServe(env, token) {
  const p = await verifyToken(env.SECRET, token);
  if (!p || typeof p.u !== 'string') return new Response('bad token', { status: 403, headers: CORS });
  const key = `v:${await sha1Hex(p.u)}`;
  let text = env.CACHE ? await env.CACHE.get(key) : null;
  if (!text) {
    const res = await fetchWithTimeout((u, i) => fetch(u, i), p.u, 8000, { headers: UA });
    if (!res || !res.ok) return new Response('source unavailable', { status: 502, headers: CORS });
    text = decodeBytes(await res.arrayBuffer());
    try {
      if (env.CACHE) await env.CACHE.put(key, text, { expirationTtl: 7 * 86400 });
    } catch {
      // best effort
    }
  }
  const vtt = toVtt(parseCues(text), Number(p.s) || 0);
  return new Response(vtt, {
    headers: { ...CORS, 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'max-age=86400' },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const res = await route(request, env, ctx, path);
    if (!path.startsWith('/a/')) {
      console.log(JSON.stringify({ kind: path.split('/')[1] || 'root', status: res.status, ua: request.headers.get('user-agent')?.slice(0, 80), origin: request.headers.get('origin') }));
    }
    return res;
  },
};

async function route(request, env, ctx, path) {
  try {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (path === '/' || path === '/manifest.json') return json(MANIFEST, 200, 3600);
    if (path === '/health') return json({ ok: !!env.SECRET, version: VERSION, ...(env.SECRET ? {} : { error: 'SECRET not set' }) }, env.SECRET ? 200 : 503);
    if (path.startsWith('/a/')) {
      const p = await verifyToken(env.SECRET, path.slice(3));
      if (!p || typeof p.u !== 'string') return json({ ok: false, error: 'bad token' }, 403);
      return json(await analyse(env, p.u, (u, i) => fetch(u, i)));
    }
    if (path.startsWith('/s/') && path.endsWith('.vtt')) return handleServe(env, path.slice(3, -4));
    const req = parseSubtitlesPath(path);
    if (req && !env.SECRET) return json({ subtitles: [], error: 'SECRET not set' }, 200, 60);
    if (req) return handleSubtitles(request, env, ctx, req);
    if (path.startsWith('/subtitles/')) return json({ subtitles: [] }, 200, 86400); // non-IMDb ids
    return json({ error: 'not found' }, 404);
  } catch (err) {
    // Never break the Stremio player: an empty list is always a valid answer.
    if (path.startsWith('/subtitles/')) return json({ subtitles: [], error: String(err?.message || err) }, 200, 60);
    return json({ error: String(err?.message || err) }, 500);
  }
}
