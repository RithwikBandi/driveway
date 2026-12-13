import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { CACHE_DIR } from './config.js';
import { canCopyVideo, execFileP, track } from './media.js';

/*
 * On-the-fly HLS (Apple's native streaming format) for anything Safari can't
 * play directly (MKV, AVI, multi-audio files...).
 *
 * - H.264 / HEVC video is copied untouched ("remux"): near-zero CPU.
 * - Other video is converted with the Mac's hardware encoder (VideoToolbox).
 * - Non-stereo-AAC audio is converted to AAC stereo (cheap).
 * - A session starts at any second of the film, so seeking anywhere is fast.
 * - ffmpeg is paused (SIGSTOP) when it gets far enough ahead of the viewer, and old
 *   segments are deleted, so the Mac's disk never fills up.
 * ffmpeg only READS the source file; segments go to ~/Library/Caches/driveway/hls.
 */

const HLS_ROOT = path.join(CACHE_DIR, 'hls');
const SEG_SECONDS = 4;
// How far ffmpeg runs ahead of the viewer, in segments. Repackaging (copy) costs almost no CPU,
// so it keeps ~6 min ready: 10-second skips and short jumps then play instantly. Converting
// (transcode) uses the CPU, so it stays ~2 min ahead.
const AHEAD = { copy: { pause: 90, resume: 60 }, transcode: { pause: 30, resume: 15 } };
const KEEP_BEHIND = 60;   // segments kept behind the viewer (~4 min) for instant rewinds
export const KEEP_BEHIND_SECONDS = KEEP_BEHIND * SEG_SECONDS;
const IDLE_MS = 90_000;
const MAX_SESSIONS = 4;

const sessions = new Map();

export async function resetHlsDir() {
  await fs.rm(HLS_ROOT, { recursive: true, force: true });
  await fs.mkdir(HLS_ROOT, { recursive: true });
}

async function keyframeAtOrBefore(abs, vIndex, t) {
  const from = Math.max(0, t - 20);
  try {
    const { stdout } = await execFileP('ffprobe', ['-v', 'error', '-select_streams', String(vIndex),
      '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time,best_effort_timestamp_time',
      '-read_intervals', `${from}%${t + 0.05}`, '-of', 'csv=p=0', abs], { timeout: 20_000, maxBuffer: 5e6 });
    const times = stdout.split('\n').flatMap((l) => l.split(',')).map(Number).filter((x) => Number.isFinite(x));
    const before = times.filter((x) => x <= t + 0.01);
    if (before.length) return Math.max(...before);
    if (times.length) return Math.min(...times);
  } catch { /* fall through */ }
  return t;
}

/**
 * Video encode options. burn: a picture subtitle track ({ index }) to draw onto the video.
 * Returns { map, args }: what to -map for the video, and the filter/encoder options.
 */
function videoArgs(info, copy, { burn = null, mapV = `0:${info.video.index}` } = {}) {
  const v = info.video;
  if (copy) return { map: mapV, args: ['-c:v', 'copy', ...(v.codec === 'hevc' ? ['-tag:v', 'hvc1'] : [])] };
  const h = v.height || 1080;
  const target = Math.min(h, 1080);
  const bitrate = target <= 480 ? '2000k' : target <= 720 ? '3500k' : '6000k';
  const pre = [];
  if (['tt', 'tb', 'bt', 'bb'].includes(v.field)) pre.push('yadif=0:-1:0');
  // Output size (1080p at most, keeping the shape; even numbers for the encoder).
  const outH = target;
  const outW = Math.max(2, Math.round(((v.width || 1920) * outH) / h / 2) * 2);
  if (h > 1080) pre.push(`scale=${outW}:${outH}`);
  const fmt = v.hdr ? 'format=p010le' : 'format=yuv420p';

  const enc = v.hdr
    // HDR source (e.g. 4K AV1 HDR10): make 10-bit HEVC with the HDR tags kept. Apple devices
    // show it in HDR, and tone-map it themselves on normal screens (no washed-out colours).
    ? ['-c:v', 'hevc_videotoolbox', '-allow_sw', '1', '-profile:v', 'main10', '-tag:v', 'hvc1',
      '-b:v', v.height > 720 ? '9000k' : '5000k', '-maxrate', v.height > 720 ? '9000k' : '5000k', '-bufsize', v.height > 720 ? '18000k' : '10000k',
      '-color_primaries', 'bt2020', '-color_trc', v.hdr, '-colorspace', 'bt2020nc']
    : ['-c:v', 'h264_videotoolbox', '-allow_sw', '1', '-b:v', bitrate, '-maxrate', bitrate,
      '-bufsize', String(parseInt(bitrate, 10) * 2) + 'k', '-profile:v', 'high'];
  enc.push('-force_key_frames', `expr:gte(t,n_forced*${SEG_SECONDS})`);

  if (!burn) return { map: mapV, args: ['-vf', [...pre, fmt].join(','), ...enc] };
  // Picture subtitles are drawn at the subtitle's own canvas shape, scaled to the picture's
  // width and lined up with its bottom edge: that also places them right on cinema-shaped
  // (cropped) films, whose subtitle canvas is taller than the picture.
  const graph = `[${mapV}]${pre.length ? pre.join(',') : 'null'}[vs];`
    // On HDR films, cap the subtitle's white at about 200 nits so it isn't blinding on HDR screens.
    + `[0:${burn.index}]scale=${outW}:-1${v.hdr ? ",format=rgba,lutrgb=r='min(val,140)':g='min(val,140)':b='min(val,140)'" : ''}[sb];`
    + `[vs][sb]overlay=(W-w)/2:H-h:eof_action=pass,${fmt}[vout]`;
  return { map: '[vout]', args: ['-filter_complex', graph, ...enc] };
}

/** Input options that start reading at a byte position (files with a keyframe map). */
export function inputAt(info, byteOff) {
  const fmt = (info.format || '').split(',')[0];
  return [...(fmt === 'mpeg' || fmt === 'mpegts' ? ['-f', fmt] : []), '-skip_initial_bytes', String(byteOff)];
}

export async function startSession({ abs, info, start = 0, audio = 0, burn = null }) {
  // Keep resource use bounded: drop the oldest sessions.
  while (sessions.size >= MAX_SESSIONS) await stopSession([...sessions.keys()][0]);

  const sid = crypto.randomBytes(9).toString('hex');
  const dir = path.join(HLS_ROOT, sid);
  await fs.mkdir(dir, { recursive: true });

  const v = info.video;
  // A picture subtitle chosen by the viewer (Blu-ray PGS etc.): drawn onto the video, so convert.
  const burnSub = v && burn != null ? info.subs.find((x) => x.index === Number(burn) && x.picture) : null;
  const copyV = !!v && !burnSub && canCopyVideo(v);
  let seek = Math.max(0, Math.min(Number(start) || 0, Math.max(0, (info.duration || 0) - 2)));
  // Files without a reliable clock (DVD) carry a keyframe map: jump straight to that byte position.
  let byteOff = 0;
  if (info.seekMap && seek > 0) {
    let p = info.seekMap[0];
    for (const q of info.seekMap) { if (q[0] <= seek) p = q; else break; }
    seek = p[0]; byteOff = p[1] - (p[1] % 2048);
  } else if (copyV && seek > 0) seek = await keyframeAtOrBefore(abs, v.index, seek);

  const a = info.audios[audio] ?? info.audios.find((x) => x.default) ?? info.audios[0];
  const copyA = !!a && a.codec === 'aac' && a.channels <= 2;

  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  // Drawing subtitles needs decoded frames: Apple's hardware decoder makes that ~4x faster for
  // H.264/HEVC (5x real time for a 4K Blu-ray). Other codecs keep the usual software path.
  if (burnSub && ['h264', 'hevc'].includes(v.codec)) args.push('-hwaccel', 'videotoolbox');
  if (byteOff > 0) args.push(...inputAt(info, byteOff));
  else if (seek > 0 && !info.seekMap) args.push('-ss', seek.toFixed(3));
  args.push('-i', abs);
  // Reading from a byte position renumbers streams, so pick them by type there.
  const vid = v ? videoArgs(info, copyV, { burn: burnSub, mapV: byteOff > 0 ? '0:v:0' : `0:${v.index}` }) : null;
  if (vid) args.push('-map', vid.map);
  if (a) args.push('-map', byteOff > 0 ? `0:a:${a.n}?` : `0:${a.index}`);
  if (vid) args.push(...vid.args);
  if (a) args.push(...(copyA ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']));
  args.push('-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-avoid_negative_ts', 'make_zero',
    '-max_muxing_queue_size', '4096',
    '-f', 'hls', '-hls_time', String(SEG_SECONDS), '-hls_list_size', '0', '-hls_playlist_type', 'event',
    '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', path.join(dir, 'seg%05d.m4s'),
    '-hls_flags', 'independent_segments+temp_file', path.join(dir, 'index.m3u8'));

  const proc = track(spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] }));
  const s = {
    sid, dir, proc, offset: seek, lastSeen: Date.now(), lastSeg: 0, cleanedBelow: 0,
    paused: false, ended: false, code: null, err: '', mode: copyV ? (copyA ? 'remux' : 'remux-audio') : 'transcode',
  };
  proc.stderr.on('data', (d) => { s.err = (s.err + d).slice(-4000); });
  proc.on('exit', (code) => { s.ended = true; s.code = code; });
  sessions.set(sid, s);
  return { sid, offset: seek, mode: s.mode, audio: a ? a.n : null, burn: burnSub ? burnSub.index : null, keepBehind: KEEP_BEHIND_SECONDS };
}

export async function stopSession(sid) {
  const s = sessions.get(sid);
  if (!s) return;
  sessions.delete(sid);
  if (!s.ended) {
    try { if (s.paused) s.proc.kill('SIGCONT'); s.proc.kill('SIGKILL'); } catch { /* gone */ }
  }
  await fs.rm(s.dir, { recursive: true, force: true }).catch(() => {});
}

export function touch(sid) {
  const s = sessions.get(sid);
  if (s) s.lastSeen = Date.now();
  return !!s;
}

async function producedCount(s) {
  try {
    const txt = await fs.readFile(path.join(s.dir, 'index.m3u8'), 'utf8');
    return (txt.match(/\.m4s/g) || []).length;
  } catch { return 0; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(150); }
  return false;
}

/** Serve one HLS file of a session, waiting briefly if ffmpeg hasn't written it yet. */
export async function hlsFile(sid, file) {
  const s = sessions.get(sid);
  if (!s) return { status: 404 };
  s.lastSeen = Date.now();
  if (!/^(index\.m3u8|init\.mp4|seg\d{5}\.m4s)$/.test(file)) return { status: 404 };
  const p = path.join(s.dir, file);

  if (file === 'index.m3u8') {
    await waitFor(async () => s.ended || (await producedCount(s)) >= 2, 25_000);
    let txt;
    try { txt = await fs.readFile(p, 'utf8'); } catch {
      return { status: s.ended ? 500 : 503, error: s.err.trim() || 'Stream did not start' };
    }
    // Start at the beginning of this session (not the "live edge").
    txt = txt.replace('#EXTM3U', '#EXTM3U\n#EXT-X-START:TIME-OFFSET=0,PRECISE=YES');
    return { status: 200, body: txt, type: 'application/vnd.apple.mpegurl' };
  }

  if (file.startsWith('seg')) {
    const idx = parseInt(file.slice(3, 8), 10);
    if (idx < s.cleanedBelow) return { status: 410 };
    s.lastSeg = idx;
    if (s.paused) { try { s.proc.kill('SIGCONT'); } catch { /* */ } s.paused = false; }
  }
  const ok = await waitFor(async () => { try { await fs.access(p); return true; } catch { return s.ended; } }, 25_000);
  if (!ok) return { status: 503 };
  try { await fs.access(p); } catch { return { status: 404 }; }
  return { status: 200, file: p, type: 'video/mp4' };
}

// Housekeeping: pause ffmpeg when far ahead, delete old segments, stop idle sessions.
setInterval(async () => {
  for (const s of [...sessions.values()]) {
    if (Date.now() - s.lastSeen > IDLE_MS) { await stopSession(s.sid); continue; }
    const produced = await producedCount(s);
    if (!s.ended) {
      const ahead = produced - s.lastSeg;
      const lim = s.mode === 'transcode' ? AHEAD.transcode : AHEAD.copy;
      if (!s.paused && ahead > lim.pause) { try { s.proc.kill('SIGSTOP'); s.paused = true; } catch { /* */ } }
      else if (s.paused && ahead < lim.resume) { try { s.proc.kill('SIGCONT'); s.paused = false; } catch { /* */ } }
    }
    const below = s.lastSeg - KEEP_BEHIND;
    while (s.cleanedBelow < below) {
      await fs.unlink(path.join(s.dir, `seg${String(s.cleanedBelow).padStart(5, '0')}.m4s`)).catch(() => {});
      s.cleanedBelow++;
    }
  }
}, 2000).unref();

export async function stopAll() {
  await Promise.all([...sessions.keys()].map(stopSession));
}

export function sessionStats() {
  return [...sessions.values()].map((s) => ({ sid: s.sid, mode: s.mode, paused: s.paused, ended: s.ended, lastSeg: s.lastSeg, code: s.code }));
}
