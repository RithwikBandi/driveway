import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { db } from './db.js';
import { CACHE_DIR } from './config.js';
import { ext, SUB_EXT, collator } from './files.js';

const execFileRaw = promisify(execFile);

/** Every ffmpeg / ffprobe / sips the server starts, so they can all be stopped on shutdown. */
export const children = new Set();
export function track(child) {
  children.add(child);
  child.once('exit', () => children.delete(child));
  return child;
}
export function killChildren() {
  for (const c of children) { try { c.kill('SIGCONT'); c.kill('SIGKILL'); } catch { /* gone */ } }
}

/** Run a tool (tracked, so shutdown can stop it). lowIO: macOS "utility" disk priority,
 *  so browsing and playback always get the drive first. */
export function execFileP(cmd, args, opts = {}, { lowIO = false } = {}) {
  const p = lowIO ? execFileRaw('/usr/sbin/taskpolicy', ['-d', 'utility', cmd, ...args], opts) : execFileRaw(cmd, args, opts);
  track(p.child);
  return p;
}

const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);
// Picture subtitles (Blu-ray PGS, DVD and DVB bitmaps): drawn onto the video on the Mac while streaming.
export const PICTURE_SUBS = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub']);
const markPictureSubs = (info) => { for (const s of info.subs || []) s.picture = PICTURE_SUBS.has(s.codec); return info; };
const NOT_VIDEO = new Set(['mjpeg', 'png', 'bmp', 'gif']);

/** ffprobe a file (read-only); results cached by path+size+mtime. */
export async function probe(abs) {
  const st = await fs.stat(abs);
  const key = `${abs}|${st.size}|${Math.floor(st.mtimeMs)}`;
  const row = db.prepare('SELECT json FROM probe WHERE key = ?').get(key);
  if (row) return markPictureSubs(JSON.parse(row.json));
  const { stdout } = await execFileP('ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', abs],
    { maxBuffer: 20e6, timeout: 45_000 });
  const info = markPictureSubs(summarize(JSON.parse(stdout), st));
  if (!info.duration && info.video) {
    // DVD .VOB files store no length and their clock restarts mid-file, and disc copies are
    // often padded with empty space. Read the video packets once to get the true length and
    // a map of keyframe positions, so jumping lands exactly where asked.
    const map = await scanKeyframes(abs, info.video.index);
    if (map) { info.duration = map.duration; info.seekMap = map.points; }
    else info.duration = await estimateDuration(abs, st.size, info.bitrate);
  }
  db.prepare('INSERT OR REPLACE INTO probe (key, json) VALUES (?, ?)').run(key, JSON.stringify(info));
  return info;
}

/** One read-only pass over the video packets: [[seconds, bytePosition], ...] for every keyframe. */
async function scanKeyframes(abs, vIndex) {
  try {
    const { stdout } = await execFileP('ffprobe', ['-v', 'error', '-select_streams', String(vIndex),
      '-show_entries', 'packet=duration_time,pos,flags', '-of', 'csv=p=0', abs],
    { timeout: 180_000, maxBuffer: 400e6 });
    let t = 0; const points = [];
    for (const line of stdout.split('\n')) {
      const [d, pos, flags] = line.split(',');
      if (flags?.startsWith('K') && Number(pos) >= 0) {
        if (!points.length || t - points[points.length - 1][0] >= 2) points.push([Math.round(t * 100) / 100, Number(pos)]);
      }
      const dur = Number(d);
      if (Number.isFinite(dur)) t += dur;
    }
    return t > 1 && points.length ? { duration: Math.round(t * 100) / 100, points } : null;
  } catch { return null; }
}

/** Last resort for files with no length: estimate it from the bitrate of the first 20 s. */
async function estimateDuration(abs, size, bitrate) {
  if (bitrate > 0) return (size * 8) / bitrate;
  try {
    const { stdout } = await execFileP('ffprobe', ['-v', 'error', '-read_intervals', '%+20',
      '-show_entries', 'packet=size,pts_time', '-of', 'csv=p=0', abs], { timeout: 30_000, maxBuffer: 50e6 });
    let bytes = 0; let tMin = Infinity; let tMax = -Infinity;
    for (const line of stdout.split('\n')) {
      const [t, s] = line.split(',').map(Number);
      if (Number.isFinite(s)) bytes += s;
      if (Number.isFinite(t)) { tMin = Math.min(tMin, t); tMax = Math.max(tMax, t); }
    }
    const span = tMax - tMin;
    if (bytes > 0 && span > 1) return Math.round((size / bytes) * span);
  } catch { /* unknown */ }
  return 0;
}

function summarize(j, st) {
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic && !NOT_VIDEO.has(s.codec_name));
  const audios = streams.filter((s) => s.codec_type === 'audio').map((s, n) => ({
    index: s.index, n, codec: s.codec_name, channels: s.channels || 2,
    lang: s.tags?.language || '', title: s.tags?.title || '', default: !!s.disposition?.default,
  }));
  const subs = streams.filter((s) => s.codec_type === 'subtitle').map((s) => ({
    index: s.index, codec: s.codec_name, lang: s.tags?.language || '', title: s.tags?.title || '',
    forced: !!s.disposition?.forced, supported: TEXT_SUBS.has(s.codec_name),
  }));
  const duration = Number(j.format?.duration) || Number(v?.duration) || 0;
  return {
    duration,
    format: j.format?.format_name || '',
    size: st.size,
    bitrate: Number(j.format?.bit_rate) || 0,
    video: v ? {
      index: v.index, codec: v.codec_name, profile: v.profile || '', pix: v.pix_fmt || '',
      width: v.width, height: v.height, tag: v.codec_tag_string || '', field: v.field_order || '',
      // HDR10 (PQ) or HLG: kept as HDR so iPhone/iPad/Mac screens show it as intended.
      hdr: ['smpte2084', 'arib-std-b67'].includes(v.color_transfer) ? v.color_transfer : '',
    } : null,
    audios,
    subs,
  };
}

/** Video can be passed through untouched (no re-encode) to Apple/Chrome players. */
export function canCopyVideo(v) {
  if (!v) return false;
  if (v.codec === 'h264') return ['yuv420p', 'yuvj420p'].includes(v.pix);
  if (v.codec === 'hevc') return ['yuv420p', 'yuv420p10le'].includes(v.pix);
  return false;
}

/** File can be streamed byte-for-byte to every browser (Safari, Chrome) as-is. */
export function canDirect(info, name) {
  const e = ext(name);
  if (!info.video) return ['mp3', 'm4a', 'aac', 'wav', 'flac'].includes(e);
  if (!['mp4', 'm4v', 'mov'].includes(e)) return false;
  const v = info.video;
  if (!canCopyVideo(v)) return false;
  if (v.codec === 'hevc' && v.tag !== 'hvc1') return false;
  if (info.audios.length > 1) return false; // need HLS for track switching
  if (info.audios.length === 1 && !['aac', 'mp3', 'alac'].includes(info.audios[0].codec)) return false;
  return true;
}

/** Subtitle files sitting next to a video (same base name, or the folder's only video). */
export function externalSubs(entries, videoName) {
  const base = videoName.replace(/\.[^.]+$/, '').toLowerCase();
  const videos = entries.filter((e) => e.kind === 'video');
  return entries
    .filter((e) => SUB_EXT.has(ext(e.name)))
    .filter((e) => e.name.toLowerCase().startsWith(base) || videos.length === 1)
    .map((e) => {
      const mid = e.name.slice(0, -(ext(e.name).length + 1)).slice(base.length).replace(/^[._\s-]+/, '');
      return { external: true, path: e.path, lang: mid.slice(0, 12), title: e.name };
    })
    .sort((a, b) => collator.compare(a.title, b.title));
}

// ---- Subtitle extraction to WebVTT (written to the Mac cache only) ----
const subJobs = new Map();
export const subtitleBusy = () => subJobs.size > 0;
fs.readdir(path.join(CACHE_DIR, 'subs')).then((names) => {
  for (const n of names) if (n.endsWith('.tmp')) fs.rm(path.join(CACHE_DIR, 'subs', n), { force: true }).catch(() => {});
}).catch(() => {});

/**
 * Subtitle track as WebVTT (cached on the Mac). Returns { file } when complete.
 * With waitMs, a long first extraction (a 14 GB film reads the whole file) returns
 * { partial } instead: the cues written so far, so the player can show them right away.
 */
export async function subtitleVtt({ abs, stream, external, waitMs = Infinity }) {
  const st = await fs.stat(abs);
  const key = crypto.createHash('sha1').update(`${abs}|${st.size}|${st.mtimeMs}|${stream ?? 'ext'}`).digest('hex');
  const out = path.join(CACHE_DIR, 'subs', `${key}.vtt`);
  try { await fs.access(out); return { file: out }; } catch { /* not cached */ }
  let job = subJobs.get(key);
  if (!job) {
    const tmp = `${out}.${process.pid}.tmp`;
    const promise = (async () => {
      const base = ['-v', 'error', '-nostdin', '-y'];
      const args = external && ext(abs) === 'vtt'
        ? null
        : [...base, '-i', abs, ...(external ? [] : ['-map', `0:${stream}`]), '-c:s', 'webvtt', '-flush_packets', '1', '-f', 'webvtt', tmp];
      if (!args) { await fs.copyFile(abs, tmp); }
      else {
        try { await execFileP('ffmpeg', args, { timeout: 30 * 60_000 }, { lowIO: true }); }
        catch (e) {
          if (!external) { await fs.rm(tmp, { force: true }); throw e; }
          // Older .srt files are often Windows-1252 rather than UTF-8.
          await execFileP('ffmpeg', [...base, '-sub_charenc', 'CP1252', '-i', abs, '-c:s', 'webvtt', '-f', 'webvtt', tmp], { timeout: 60_000 });
        }
      }
      await fs.rename(tmp, out);
      return out;
    })().finally(() => subJobs.delete(key));
    promise.catch(() => {}); // callers that stopped waiting must not crash the server
    job = { promise, tmp };
    subJobs.set(key, job);
  }
  if (waitMs === Infinity) return { file: await job.promise };
  let timer;
  const done = await Promise.race([
    job.promise.then((file) => ({ file })),
    new Promise((r) => { timer = setTimeout(() => r(null), waitMs); }),
  ]).finally(() => clearTimeout(timer));
  return done || { partial: job.tmp };
}
