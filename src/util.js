// Small helpers shared by the Worker modules.

const enc = new TextEncoder();

export async function sha1Hex(text) {
  const d = await crypto.subtle.digest('SHA-1', enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data))).slice(0, 12);
}

/** Signed, URL-safe token carrying a small JSON payload (prevents open-proxy abuse). */
export async function signToken(secret, payload) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return `${body}.${b64url(await hmac(secret, body))}`;
}

/** Compares two strings in time that does not depend on where they first differ. */
export function safeEqual(a, b) {
  a = String(a);
  b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function verifyToken(secret, token) {
  if (!secret) return null;
  const [body, sig] = String(token).split('.');
  if (!body || !sig) return null;
  if (!safeEqual(b64url(await hmac(secret, body)), sig)) return null;
  try {
    return JSON.parse(new TextDecoder().decode(fromB64url(body)));
  } catch {
    return null;
  }
}

/** fetch with a hard timeout; never throws on timeout, returns null instead. */
export async function fetchWithTimeout(fetcher, url, ms, init = {}) {
  const ctrl = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      ctrl.abort('timeout');
      resolve(null);
    }, ms);
  });
  try {
    // race as well as abort: some fetch implementations ignore the signal
    return await Promise.race([fetcher(url, { ...init, signal: ctrl.signal }), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Resolve after ms with the given value (for racing against deadlines). */
export function sleep(ms, value) {
  return new Promise((r) => setTimeout(() => r(value), ms));
}
