// Candidate discovery from free Stremio subtitle addons.
import { releaseScore, wrongEpisode } from './release.js';

export const SOURCES = {
  // OpenSubtitles v3 PRO: the dexter21767.com config URL 302-redirects here; calling the target directly
  // avoids a hop that fails (HTTP 525) from Cloudflare Workers.
  osPro: 'https://opensubtitles.stremio.homes/vi/ai-translated=false%7Cfrom=all%7Cauto-adjustment=true',
  subSense: `https://subsense.nepiraw.com/visubs01-${encodeURIComponent(
    JSON.stringify({ languages: ['vie', 'eng'], maxSubtitles: 10 }),
  )}`,
  vipTorrent: 'https://addon.viptorrent.workers.dev',
  osV3: 'https://opensubtitles-v3.strem.io',
};

const MACHINE_TRANSLATED = /subtitlecat/i;
export const MAX_VIE = 12;
export const MAX_ENG = 5;

/** Map one addon's /subtitles response into normalised candidates. */
export function normalise(source, subtitles) {
  const out = [];
  for (const s of subtitles || []) {
    if (!s || typeof s.url !== 'string' || !/^https?:\/\//.test(s.url)) continue;
    const lang = s.lang === 'vie' || s.lang === 'vi' ? 'vie' : s.lang === 'eng' || s.lang === 'en' ? 'eng' : null;
    if (!lang) continue;
    if (source === 'osPro') {
      out.push({ lang, url: s.url, source: 'OpenSubtitles', release: String(s.id || '').split('|').slice(2).join('|') });
    } else if (source === 'subSense') {
      const parts = String(s.label || '').split(' · ');
      if (MACHINE_TRANSLATED.test(parts[0])) continue;
      out.push({ lang, url: s.url, source: parts[0] || 'SubSense', release: parts[2] || '' });
    } else if (source === 'vipTorrent') {
      // VipTorrent titles echo the playing filename, so they carry no release evidence.
      out.push({ lang, url: s.url, source: 'VipTorrent', release: '' });
    } else if (source === 'osV3') {
      out.push({ lang, url: s.url, source: 'OpenSubtitles', release: s.movieReleaseName || '', hashMatch: s.m === 'h' });
    }
  }
  return out;
}

/** Filter, score, de-duplicate and cap candidates for one request. */
export function selectCandidates(all, { filename, season, episode }) {
  const seen = new Set();
  const pool = [];
  for (const c of all) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    if (wrongEpisode(c.release, season, episode)) continue;
    pool.push({ ...c, hashMatch: !!c.hashMatch, rel: releaseScore(c.release, filename) + (c.hashMatch ? 100 : 0) });
  }
  const order = (x, y) => y.rel - x.rel;
  const vie = pool.filter((c) => c.lang === 'vie').sort(order).slice(0, MAX_VIE);
  const eng = pool.filter((c) => c.lang === 'eng').sort(order).slice(0, MAX_ENG);
  return [...vie, ...eng].map((c, i) => ({ ...c, id: `c${i}` }));
}

const TYPES = new Set(['movie', 'series']);
const ID_RE = /^tt\d+(?::\d{1,4}:\d{1,5})?$/;

/** Parse a Stremio subtitles path: /subtitles/<type>/<id>[/<extra>].json */
export function parseSubtitlesPath(pathname) {
  const m = /^\/subtitles\/([^/]+)\/([^/]+?)(?:\/([^/]+?))?\.json$/.exec(pathname);
  if (!m) return null;
  const type = decodeURIComponent(m[1]);
  const id = decodeURIComponent(m[2]);
  // Both go into the upstream addon URLs, so accept only the shapes Stremio sends
  // (a decoded "/" or ".." would otherwise reach other paths on those hosts).
  if (!TYPES.has(type) || !ID_RE.test(id)) return null;
  const extra = Object.fromEntries(new URLSearchParams(m[3] || ''));
  const [imdb, s, e] = id.split(':');
  const season = s !== undefined ? Number(s) : null;
  const episode = e !== undefined ? Number(e) : null;
  return {
    type,
    id,
    imdb,
    season: Number.isFinite(season) ? season : null,
    episode: Number.isFinite(episode) ? episode : null,
    filename: extra.filename || '',
    videoSize: extra.videoSize || '',
    videoHash: extra.videoHash || '',
  };
}

/** Build the per-source list URL with the same extra Stremio sent us. */
export function listUrl(base, req) {
  const parts = [];
  for (const k of ['filename', 'videoSize', 'videoHash']) {
    if (req[k]) parts.push(`${k}=${encodeURIComponent(req[k])}`);
  }
  const ex = parts.join('&');
  return `${base}/subtitles/${encodeURIComponent(req.type)}/${encodeURIComponent(req.id).replace(/%3A/g, ':')}${ex ? `/${ex}` : ''}.json`;
}
