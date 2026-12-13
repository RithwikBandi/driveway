import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { CACHE_DIR, LIMITS } from './config.js';
import { execFileP, probe } from './media.js';
import { inputAt } from './hls.js';
import { ext } from './files.js';

/*
 * Thumbnail / preview generation. Sources are only READ (ffmpeg -i, sips input);
 * every output goes to ~/Library/Caches/driveway.
 *
 * The queue is LIFO and drops requests whose browser connection closed, so the
 * spinning drive always works on what is on screen right now.
 */
const MAX_RUNNING = 4;
const queue = [];
let running = 0;
const inflight = new Map();

function enqueue(key, job, signal) {
  if (inflight.has(key)) return inflight.get(key);
  const p = new Promise((resolve, reject) => {
    queue.push({ job, resolve, reject, signal });
    pump();
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// Busy = something is being made for a person right now (the idle preparer waits).
export const thumbBusy = () => running > 0 || queue.length > 0;

function pump() {
  while (running < MAX_RUNNING && queue.length) {
    const it = queue.shift(); // first asked, first served (top of the screen first)
    if (it.signal?.aborted) { it.reject(new Error('aborted')); continue; }
    running++;
    it.job().then(it.resolve, it.reject).finally(() => { running--; pump(); });
  }
}

async function exists(p) { try { await fs.access(p); return true; } catch { return false; } }

const keyOf = async (abs, extra) => {
  const st = await fs.stat(abs);
  return { st, key: crypto.createHash('sha1').update(`${abs}|${st.size}|${st.mtimeMs}|${extra}`).digest('hex') };
};

async function sipsJpeg(abs, out, maxDim, quality) {
  const tmp = `${out}.${process.pid}.tmp.jpg`;
  await execFileP('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '-Z', String(maxDim), abs, '--out', tmp], { timeout: 60_000 });
  await fs.rename(tmp, out);
}

async function ffFrame(abs, vIndex, t, out, width, info) {
  const tmp = `${out}.${process.pid}.tmp.jpg`;
  // DVD files (keyframe map): start reading at the nearest keyframe's byte position.
  let input = ['-ss', String(Math.max(0, t))];
  if (info?.seekMap) {
    let p = info.seekMap[0];
    for (const q of info.seekMap) { if (q[0] <= t) p = q; else break; }
    input = p[1] > 0 ? inputAt(info, p[1] - (p[1] % 2048)) : [];
  }
  const args = ['-v', 'error', '-nostdin', '-y', ...input, '-i', abs,
    '-map', info?.seekMap ? '0:v:0' : `0:${vIndex}`, '-frames:v', '1', '-vf', `scale=${width}:-2:flags=fast_bilinear`, '-q:v', '5', tmp];
  await execFileP('ffmpeg', args, { timeout: 60_000 });
  await fs.access(tmp);
  await fs.rename(tmp, out);
}

/** Grid thumbnail for an image or video. Returns the cached JPEG path. */
export async function thumbnail(abs, kind, width, signal) {
  const w = Math.min(Math.max(Number(width) || 360, 120), 720);
  const { key } = await keyOf(abs, `t${w}`);
  const out = path.join(CACHE_DIR, 'thumbs', key.slice(0, 2), `${key}.jpg`);
  if (await exists(out)) return out;
  await fs.mkdir(path.dirname(out), { recursive: true });
  return enqueue(key, async () => {
    if (await exists(out)) return out;
    if (kind === 'image') {
      await sipsJpeg(abs, out, w, 70);
    } else {
      const info = await probe(abs);
      if (!info.video) throw new Error('no video stream');
      const t = info.duration ? Math.min(info.duration * 0.12, 300) : 5;
      try { await ffFrame(abs, info.video.index, t, out, w, info); }
      catch { await ffFrame(abs, info.video.index, 0, out, w, info); }
    }
    return out;
  }, signal);
}

/** Scrub-bar preview frame (rounded to 10 s so it caches well). */
export async function previewFrame(abs, t, signal) {
  const ts = Math.max(0, Math.floor(Number(t) / 10) * 10);
  const { key } = await keyOf(abs, `f${ts}`);
  const out = path.join(CACHE_DIR, 'thumbs', key.slice(0, 2), `${key}.jpg`);
  if (await exists(out)) return out;
  await fs.mkdir(path.dirname(out), { recursive: true });
  return enqueue(key, async () => {
    const info = await probe(abs);
    if (!info.video) throw new Error('no video stream');
    // A time past the end (e.g. a stale resume point) gives no frame: use the last seconds instead.
    const at = info.duration ? Math.min(ts, Math.max(0, info.duration - 1)) : ts;
    await ffFrame(abs, info.video.index, at, out, 320, info);
    return out;
  }, signal);
}

const SAFE_DIRECT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp']);

/**
 * Full-screen image. Small web-friendly files are served as-is; HEIC/DNG/huge
 * photos are converted to a 2560px JPEG (cached) so every device shows them fast.
 */
export async function displayImage(abs, signal) {
  const e = ext(abs);
  const { st, key } = await keyOf(abs, 'd2560');
  if (SAFE_DIRECT.has(e) && st.size < 3 * 1024 * 1024) return { file: abs, direct: true };
  const out = path.join(CACHE_DIR, 'images', key.slice(0, 2), `${key}.jpg`);
  if (await exists(out)) return { file: out };
  await fs.mkdir(path.dirname(out), { recursive: true });
  const file = await enqueue(key, async () => { await sipsJpeg(abs, out, 2560, 82); return out; }, signal);
  return { file };
}

/** Keep cache folders under their size limits (oldest files removed first). */
export async function pruneCaches() {
  for (const [dir, limit] of Object.entries(LIMITS)) {
    const root = path.join(CACHE_DIR, dir);
    const files = [];
    async function walk(d) {
      for (const ent of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) await walk(p);
        else { const s = await fs.stat(p).catch(() => null); if (s) files.push({ p, size: s.size, at: s.atimeMs }); }
      }
    }
    await walk(root);
    let total = files.reduce((a, f) => a + f.size, 0);
    if (total <= limit) continue;
    files.sort((a, b) => a.at - b.at);
    for (const f of files) {
      if (total <= limit * 0.8) break;
      await fs.unlink(f.p).catch(() => {});
      total -= f.size;
    }
  }
}
