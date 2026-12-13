import { useEffect, useState, useSyncExternalStore } from 'react';

// ---------------- API ----------------
async function j(url, opts = {}) {
  const r = await fetch(url, {
    credentials: 'same-origin',
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (r.status === 401 && !url.startsWith('/api/login')) {
    window.dispatchEvent(new Event('rm-logout'));
    throw new Error('Login required');
  }
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.json()).error; } catch { /* no body */ }
    const e = new Error(msg || `Error ${r.status}`); e.status = r.status; throw e;
  }
  return r.json();
}
const enc = encodeURIComponent;

export const api = {
  status: () => j('/api/status'),
  prep: () => j('/api/prep'),
  login: (pin) => j('/api/login', { method: 'POST', body: JSON.stringify({ pin }) }),
  list: (p) => j(`/api/list?path=${enc(p)}`),
  info: (p) => j(`/api/info?path=${enc(p)}`),
  play: (path, start, audio, replace, burn = null) => j('/api/play', { method: 'POST', body: JSON.stringify({ path, start, audio, replace, burn }) }),
  stop: (sid) => fetch(`/api/play/${sid}`, { method: 'DELETE', keepalive: true }).catch(() => {}),
  ping: (sid) => fetch(`/api/play/${sid}/ping`, { method: 'POST' }).catch(() => {}),
  progress: (path, position, duration) => fetch('/api/progress', {
    method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, position, duration }),
  }).catch(() => {}),
  continue: () => j('/api/continue'),
  search: (q) => j(`/api/search?q=${enc(q)}`),
  reindex: () => j('/api/reindex', { method: 'POST', body: '{}' }),
};

export const media = {
  file: (p) => `/api/file?path=${enc(p)}`,
  thumb: (p, w = 400) => `/api/thumb?w=${w}&path=${enc(p)}`,
  cover: (p) => `/api/cover?path=${enc(p)}`,
  image: (p) => `/api/image?path=${enc(p)}`,
  frame: (p, t) => `/api/frame?t=${Math.floor(t / 10) * 10}&path=${enc(p)}`,
  subs: (p, stream) => `/api/subs?path=${enc(p)}${stream === undefined ? '' : `&stream=${stream}`}`,
};

// Small in-memory cache so going "back" into a folder is instant.
export const listCache = new Map();
export async function listFolder(p) {
  const d = await api.list(p);
  listCache.set(p, d);
  return d;
}

// ---------------- Router (hash based, keeps an in-app depth for "back") ----------------
const routeListeners = new Set();
const emit = () => routeListeners.forEach((f) => f());
window.addEventListener('popstate', emit);
window.addEventListener('hashchange', emit);

export function nav(hash, { replace = false } = {}) {
  const depth = (history.state?.d || 0) + (replace ? 0 : 1);
  const from = replace ? history.state?.from : location.hash || '#/';
  if (replace) history.replaceState({ d: depth, from }, '', hash);
  else history.pushState({ d: depth, from }, '', hash);
  emit();
}

/** Go to a page like Finder's "enclosing folder": step back in history when that is where we
 *  came from (keeps the scroll position), otherwise open it. */
export function goTo(hash) {
  const norm = (h) => (h === '' || h === '#' ? '#/' : h);
  if (norm(history.state?.from || '') === norm(hash) && (history.state?.d || 0) > 0) history.back();
  else nav(hash);
}

/** Go back inside the app if possible, otherwise to a sensible parent. */
export function back(fallbackHash) {
  if ((history.state?.d || 0) > 0) history.back();
  else nav(fallbackHash, { replace: true });
}

function parse(hash) {
  const s = hash.replace(/^#/, '');
  const [p, qs] = s.split('?');
  const parts = p.split('/').filter(Boolean);
  if (!parts.length) return { name: 'home' };
  const [k, ...rest] = parts;
  const arg = rest.length ? decodeURIComponent(rest.join('/')) : '';
  const names = { f: 'folder', v: 'video', p: 'photo', s: 'search' };
  return { name: names[k] || 'home', arg, query: new URLSearchParams(qs || '') };
}

export function useRoute() {
  const hash = useSyncExternalStore(
    (cb) => { routeListeners.add(cb); return () => routeListeners.delete(cb); },
    () => location.hash,
  );
  return parse(hash);
}

export const href = {
  home: () => '#/',
  folder: (p) => (p ? `#/f/${enc(p)}` : '#/'),
  video: (p) => `#/v/${enc(p)}`,
  photo: (p) => `#/p/${enc(p)}`,
  search: (q = '') => `#/s${q ? `?q=${enc(q)}` : ''}`,
};

export const openItem = (e, opts) => {
  if (e.kind === 'dir') nav(href.folder(e.path), opts);
  else if (e.kind === 'video' || e.kind === 'audio') nav(href.video(e.path), opts);
  else if (e.kind === 'image') nav(href.photo(e.path), opts);
};

export const parentOf = (p) => p.split('/').slice(0, -1).join('/');

/** The served drive's name (from /api/status), e.g. "Media"; shown as the root of every path. */
let DRIVE = '';
export const setDriveName = (n) => { DRIVE = n || ''; };
export const driveName = () => DRIVE || 'Drive';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const collatorCompare = (a, b) => collator.compare(a, b);

// ---------------- Formatting ----------------
export function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export function fmtSize(b) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b >= 10 || i === 0 ? Math.round(b) : b.toFixed(1)} ${u[i]}`;
}

export const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

const LANGS = {
  eng: 'English', en: 'English', tel: 'Telugu', te: 'Telugu', tam: 'Tamil', ta: 'Tamil', hin: 'Hindi', hi: 'Hindi',
  mal: 'Malayalam', ml: 'Malayalam', kan: 'Kannada', kn: 'Kannada', jpn: 'Japanese', ja: 'Japanese', kor: 'Korean',
  chi: 'Chinese', zho: 'Chinese', spa: 'Spanish', fre: 'French', fra: 'French', ger: 'German', deu: 'German',
  ita: 'Italian', por: 'Portuguese', rus: 'Russian', ara: 'Arabic', ben: 'Bengali', mar: 'Marathi', urd: 'Urdu',
  dut: 'Dutch', nld: 'Dutch', swe: 'Swedish', dan: 'Danish', fin: 'Finnish', nob: 'Norwegian', pol: 'Polish',
  tur: 'Turkish', tha: 'Thai', vie: 'Vietnamese', ind: 'Indonesian', heb: 'Hebrew', gre: 'Greek', cze: 'Czech',
  hun: 'Hungarian', rum: 'Romanian', ice: 'Icelandic', und: 'Unknown',
};
export const langName = (code) => LANGS[(code || '').toLowerCase()] || (code ? code.toUpperCase() : '');

export function audioLabel(a) {
  const lang = langName(a.lang) || `Track ${a.n + 1}`;
  const ch = a.channels >= 6 ? '5.1' : a.channels === 2 ? 'Stereo' : a.channels === 1 ? 'Mono' : `${a.channels}ch`;
  const title = a.title && !a.title.toLowerCase().includes(lang.toLowerCase()) ? ` · ${a.title}` : '';
  return { main: lang, sub: `${a.codec.toUpperCase()} ${ch}${title}` };
}

const SUB_KINDS = {
  hdmv_pgs_subtitle: 'Blu-ray (picture)', dvd_subtitle: 'DVD (picture)', dvb_subtitle: 'TV (picture)', xsub: 'Picture',
  subrip: 'SRT', ass: 'ASS', ssa: 'SSA', webvtt: 'VTT', mov_text: 'Text',
};
export function subLabel(s) {
  if (s.external) return { main: s.lang ? langName(s.lang) || s.lang : 'External file', sub: s.title };
  const kind = SUB_KINDS[s.codec] || s.codec.toUpperCase();
  return { main: langName(s.lang) || `Subtitle track ${s.index}`, sub: [s.title, s.forced ? 'Forced' : '', kind].filter(Boolean).join(' · ') };
}

/** Friendly title from a release file name. */
export function prettyName(name) {
  return name.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The show / album a file belongs to, e.g. "Death Note" for ".../Death.Note.(2006).1080p.../01 - Rebirth.mkv".
 *  Skips generic folders like "S1", "Season 2", "VIDEO_TS". */
export function showName(path) {
  const parts = path.split('/').slice(0, -1).reverse();
  const generic = /^(s\d+|season ?\d+|video_ts.*|disc ?\d+|cd ?\d+|episodes?|extras?)$/i;
  const folder = parts.find((p) => !generic.test(p.trim()));
  if (!folder) return '';
  const clean = folder.replace(/[._]+/g, ' ').split(/\s*[([]|\s(19|20)\d\d\b|\s\d{3,4}p\b/i)[0].trim();
  return clean || folder;
}

// ---------------- Prefs ----------------
export function useLocal(key, initial) {
  const [v, setV] = useState(() => {
    try { const s = localStorage.getItem(key); return s === null ? initial : JSON.parse(s); } catch { return initial; }
  });
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } }, [key, v]);
  return [v, setV];
}
export const pref = {
  get: (k, d) => { try { const s = localStorage.getItem(k); return s === null ? d : JSON.parse(s); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } },
};

export const isTouch = () => matchMedia('(pointer: coarse)').matches;
