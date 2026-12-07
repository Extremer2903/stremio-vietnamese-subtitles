// Release-name parsing and similarity to the playing file.

const SERVICES = [
  ['NF', /\b(nf|netflix)\b/],
  ['AMZN', /\b(amzn|amazon)\b/],
  ['HMAX', /\b(hmax|max)\b(?=.*\bweb)|\bhbo\b/],
  ['DSNP', /\b(dsnp|disney)\b/],
  ['ATVP', /\b(atvp|appletv)\b/],
  ['HULU', /\bhulu\b/],
  ['PCOK', /\bpcok\b/],
  ['STAN', /\bstan\b/],
  ['ITUNES', /\bitunes\b/],
];
const SOURCES = [
  ['BLURAY', /\b(blu-?ray|bdrip|brrip|bdremux|remux|bd)\b/],
  ['WEB', /\bweb(-?dl|-?rip)?\b/],
  ['HDTV', /\bhdtv\b/],
  ['DVD', /\bdvd(rip)?\b/],
];

function norm(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\.(mkv|mp4|avi|srt|vtt|ass|ssa|sub|zip)$/g, '')
    .replace(/[._[\]()]+/g, ' ');
}

/** Season/episode from a release or file name; {season, episode} or null. */
export function parseEpisode(name) {
  const s = norm(name);
  const m = /\bs(\d{1,2})\s?e(\d{1,3})\b/.exec(s) || /\b(\d{1,2})x(\d{2,3})\b/.exec(s);
  return m ? { season: Number(m[1]), episode: Number(m[2]) } : null;
}

export function parseRelease(name) {
  const s = norm(name);
  const service = SERVICES.find(([, re]) => re.test(s))?.[0] || null;
  const source = service ? 'WEB' : SOURCES.find(([, re]) => re.test(s))?.[0] || null;
  const res = /\b(2160p|1080p|720p|480p)\b/.exec(s)?.[1] || null;
  const gm = /-\s?([a-z0-9]{2,15})\s*$/i.exec(String(name || '').replace(/\.(mkv|mp4|avi|srt|vtt)$/i, ''));
  const group = gm ? gm[1].toLowerCase() : null;
  return { service, source, res, group };
}

/** Score how likely a subtitle made for `subName` has the timing of the file `fileName`. */
export function releaseScore(subName, fileName) {
  if (!subName || !fileName) return 0;
  const a = parseRelease(subName);
  const b = parseRelease(fileName);
  let score = 0;
  if (a.group && b.group && a.group === b.group) score += 40;
  if (a.service && b.service) score += a.service === b.service ? 25 : -10;
  else if (a.source && b.source) {
    if (a.source === b.source) score += a.source === 'BLURAY' ? 15 : 5;
    else if (a.source === 'HDTV' || b.source === 'HDTV' || a.source === 'DVD' || b.source === 'DVD') score -= 5;
  }
  if (a.res && b.res && a.res === b.res) score += 3;
  return score;
}

/** True when the name explicitly names a different episode than requested. */
export function wrongEpisode(name, season, episode) {
  if (season === null || season === undefined || episode === null || episode === undefined) return false;
  const ep = parseEpisode(name);
  return !!ep && (ep.season !== season || ep.episode !== episode);
}
