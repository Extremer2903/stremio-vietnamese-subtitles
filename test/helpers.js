import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeBytes, parseCues, profile } from '../src/subtitle.js';
import { releaseScore } from '../src/release.js';

export const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const LABELS = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(FIX, 'labels.json'), 'utf8')));
export const BB_FILE = 'Breaking.Bad.S01E01.Pilot.1080p.NF.WEB-DL.DDP5.1.H.264-playWEB.mkv';
export const DUNE_FILE = 'Dune Part One (2021) [1080p AV1, 7.1 Opus]-dith3r.mkv';

export function fixtureCandidate(file, filename) {
  const release = file.includes('_vip') ? '' : LABELS[file] || '';
  const bytes = fs.readFileSync(path.join(FIX, file));
  return {
    id: file,
    lang: 'vie',
    source: file,
    release,
    rel: releaseScore(release, filename),
    hashMatch: false,
    profile: profile(parseCues(decodeBytes(bytes))),
  };
}

/** In-memory KV namespace with the subset of the API the Worker uses. */
export function memoryKV() {
  const m = new Map();
  return {
    store: m,
    async get(k, type) {
      if (!m.has(k)) return null;
      return type === 'json' ? JSON.parse(m.get(k)) : m.get(k);
    },
    async put(k, v) {
      m.set(k, v);
    },
  };
}
