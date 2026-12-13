import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './config.js';

export const VIDEO_EXT = new Set(['mkv', 'mp4', 'm4v', 'mov', 'avi', 'wmv', 'flv', 'webm', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', '3gp', 'ogv', 'vob', 'divx', 'rmvb', 'asf']);
export const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'dng', 'avif']);
export const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'wav', 'flac', 'aiff', 'aif']);
export const SUB_EXT = new Set(['srt', 'vtt', 'ass', 'ssa']);

const HIDDEN_NAMES = new Set(['system volume information', 'autorun.inf', 'desktop.ini', 'thumbs.db']);

export const ext = (n) => {
  const i = n.lastIndexOf('.');
  return i > 0 ? n.slice(i + 1).toLowerCase() : '';
};

export function kindOf(name, isDir, size) {
  if (isDir) return 'dir';
  const e = ext(name);
  // ".ts" is also TypeScript source: real MPEG-TS video files are never tiny.
  if (e === 'ts' && size != null && size < 1024 * 1024) return 'other';
  if (VIDEO_EXT.has(e)) return 'video';
  if (IMAGE_EXT.has(e)) return 'image';
  if (AUDIO_EXT.has(e)) return 'audio';
  if (SUB_EXT.has(e)) return 'sub';
  return 'other';
}

// Windows/macOS system clutter: "._" AppleDouble files, $RECYCLE.BIN, etc.
export const isHidden = (n) =>
  n.startsWith('.') || n.startsWith('$') || HIDDEN_NAMES.has(n.toLowerCase()) || ext(n) === 'aae';
// Developer folders full of tiny files: not media, skipped by search and preview preparation.
export const isDevClutter = (n) => n === 'node_modules' || n === '__pycache__' || n === 'Pods' || n === 'DerivedData';

export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export class HttpError extends Error {
  constructor(statusCode, message) { super(message); this.statusCode = statusCode; }
}

let rootRealCache = null;
export async function rootReal() {
  if (rootRealCache) {
    try { await fs.access(rootRealCache); return rootRealCache; } catch { rootRealCache = null; }
  }
  try { rootRealCache = await fs.realpath(ROOT); } catch { throw new HttpError(503, 'The drive is not connected'); }
  return rootRealCache;
}

export async function driveConnected() {
  try { await rootReal(); return true; } catch { return false; }
}

/**
 * Resolve a client-supplied relative path to an absolute path INSIDE the drive.
 * Rejects "..", NUL bytes, and symlinks that escape the drive.
 */
export async function resolveSafe(rel = '') {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new HttpError(400, 'Bad path');
  const parts = rel.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw new HttpError(400, 'Bad path');
  const root = await rootReal();
  const joined = path.join(root, ...parts);
  let real;
  try { real = await fs.realpath(joined); } catch { throw new HttpError(404, 'Not found'); }
  if (real !== root && !real.startsWith(root + path.sep)) throw new HttpError(403, 'Forbidden');
  return { abs: real, rel: parts.join('/') };
}

export async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; await fn(items[idx], idx); }
  });
  await Promise.all(workers);
}

const listCache = new Map(); // abs -> { mtimeMs, at, entries }

export async function listDir(abs, rel) {
  const st = await fs.stat(abs);
  if (!st.isDirectory()) throw new HttpError(400, 'Not a folder');
  const hit = listCache.get(abs);
  if (hit && hit.mtimeMs === st.mtimeMs && Date.now() - hit.at < 60_000) return hit.entries;

  const dirents = (await fs.readdir(abs, { withFileTypes: true })).filter((d) => !isHidden(d.name));
  const out = [];
  await mapLimit(dirents, 24, async (d) => {
    let s;
    try { s = await fs.stat(path.join(abs, d.name)); } catch { return; }
    const isDir = s.isDirectory();
    if (isDir && d.name.toLowerCase().endsWith('.app')) return;
    out.push({
      name: d.name,
      path: rel ? `${rel}/${d.name}` : d.name,
      kind: kindOf(d.name, isDir, s.size),
      size: isDir ? 0 : s.size,
      mtime: Math.floor(s.mtimeMs),
    });
  });
  out.sort((a, b) =>
    (a.kind === 'dir') === (b.kind === 'dir') ? collator.compare(a.name, b.name) : a.kind === 'dir' ? -1 : 1);
  listCache.set(abs, { mtimeMs: st.mtimeMs, at: Date.now(), entries: out });
  if (listCache.size > 500) listCache.delete(listCache.keys().next().value);
  return out;
}

export const MIME = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac',
  vtt: 'text/vtt', srt: 'text/plain',
};
