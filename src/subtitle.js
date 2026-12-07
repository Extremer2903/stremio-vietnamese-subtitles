// Subtitle decoding, parsing, cleaning and WebVTT serialisation.

const AD_PATTERN =
  /(quảng cáo|liên hệ|https?:\/\/|www\.|\.(com|net|org|vn|io|xyz|cloud)\b|viptorrent|đồng bộ (chuẩn|thành công)|tối ưu phụ đề|phudeviet|subscene|opensubtitles|subsource|subdl|yêu súp|support us|become vip)/iu;
const KEEP_TAGS = /^<\/?(i|b|u)>$/i;

/** Decode subtitle bytes: BOM aware, strict UTF-8 first, then legacy fallbacks. */
export function decodeBytes(input) {
  let bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    for (const enc of ['windows-1258', 'windows-1252']) {
      try {
        return new TextDecoder(enc).decode(bytes);
      } catch {
        // encoding not supported by this runtime, try the next one
      }
    }
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** Parse "HH:MM:SS,mmm", "MM:SS.mmm" (VTT) into milliseconds; null if invalid. */
export function parseTimestamp(raw) {
  const m = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/.exec(raw);
  if (!m) return null;
  const frac = m[4].padEnd(3, '0');
  return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(frac);
}

/** Strip styling except <i>/<b>/<u>, ASS override blocks and stray whitespace. */
export function cleanText(text) {
  return text
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]*>/g, (tag) => (KEEP_TAGS.test(tag) ? tag.toLowerCase() : ''))
    .replace(/&nbsp;/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

export function isAdText(text) {
  return AD_PATTERN.test(text);
}

/** Parse SRT or WebVTT text into sorted cues {s, e, t} (ms). Tolerates missing blank lines. */
export function parseCues(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  let i = 0;
  while (i < lines.length) {
    // WebVTT comment/style blocks (OS PRO comments out cues as "NOTE 00:00:05.800 --> ...").
    if (/^(NOTE|STYLE|REGION)(\s|$)/.test(lines[i].trim())) {
      while (i < lines.length && lines[i].trim() !== '') i++;
      continue;
    }
    const arrow = lines[i].indexOf('-->');
    if (arrow < 0) {
      i++;
      continue;
    }
    const s = parseTimestamp(lines[i].slice(0, arrow));
    const e = parseTimestamp(lines[i].slice(arrow + 3));
    i++;
    const body = [];
    while (i < lines.length && lines[i].trim() !== '' && !lines[i].includes('-->')) body.push(lines[i++]);
    if (body.length && /^\d+$/.test(body[body.length - 1].trim()) && lines[i]?.includes('-->')) body.pop();
    const t = cleanText(body.join('\n'));
    if (s !== null && e !== null && e > s && t) cues.push({ s, e, t });
  }
  cues.sort((a, b) => a.s - b.s);
  return cues;
}

const VI_SET = new Set('ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ');

/** Share of letters that carry Vietnamese-specific diacritics. */
export function vietnameseRatio(cues) {
  let vi = 0;
  let all = 0;
  for (const { t } of cues) {
    const low = t.toLowerCase();
    for (let k = 0; k < low.length; k++) {
      const ch = low[k];
      if (VI_SET.has(ch)) {
        vi++;
        all++;
      } else if (ch.toUpperCase() !== ch || (ch >= 'a' && ch <= 'z')) all++;
    }
  }
  return all ? vi / all : 0;
}

/** 32-bit FNV-1a over lower-cased dialogue without spaces/punctuation. */
export function textKey(cues) {
  let h = 0x811c9dc5;
  for (const { t } of cues) {
    const low = t.toLowerCase();
    for (let k = 0; k < low.length; k++) {
      const c = low.charCodeAt(k);
      if (c < 0x30 || (c > 0x39 && c < 0x61) || (c > 0x7a && c < 0xc0)) continue;
      h ^= c;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return h.toString(16);
}

function fmt(ms) {
  const v = Math.max(0, Math.round(ms));
  const h = Math.floor(v / 3600000);
  const m = Math.floor((v % 3600000) / 60000);
  const s = Math.floor((v % 60000) / 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(v % 1000, 3)}`;
}

/** Serialise cues to WebVTT, shifting by shiftMs and dropping advert/watermark cues. */
export function toVtt(cues, shiftMs = 0) {
  const out = ['WEBVTT', ''];
  for (const c of cues) {
    if (isAdText(c.t)) continue;
    const s = c.s + shiftMs;
    const e = c.e + shiftMs;
    if (e <= 0) continue;
    out.push(`${fmt(s)} --> ${fmt(e)}`, c.t.replace(/-->/g, '→'), '');
  }
  return out.join('\n');
}

/** Compact timing profile used for alignment (cheap to cache and to transfer). */
export function profile(cues) {
  const kept = cues.filter((c) => !isAdText(c.t));
  return {
    n: kept.length,
    starts: kept.map((c) => c.s),
    ends: kept.map((c) => c.e),
    lastMs: kept.length ? kept[kept.length - 1].e : 0,
    viRatio: Number(vietnameseRatio(kept).toFixed(4)),
    key: textKey(kept),
  };
}
