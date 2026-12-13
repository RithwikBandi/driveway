import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig, DRIVE_NAME } from './config.js';
import { db } from './db.js';
import { resolveSafe, listDir, HttpError, ext, MIME, kindOf, driveConnected } from './files.js';
import { probe, canDirect, externalSubs, subtitleVtt } from './media.js';
import { thumbnail, previewFrame, displayImage, pruneCaches } from './thumbs.js';
import { startSession, stopSession, touch, hlsFile, resetHlsDir, stopAll, sessionStats } from './hls.js';
import { buildIndex, indexState, search } from './indexer.js';
import { warmLoop, warmState, noteUse } from './warmer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(here, '..', 'web', 'dist');

export async function createServer() {
  const config = loadConfig();
  const token = () => crypto.createHmac('sha256', config.secret).update(`ok:${config.pin}`).digest('hex');

  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  await app.register(cookie);

  // ---------- auth (PIN) ----------
  const failures = new Map(); // ip -> [timestamps]
  const OPEN = new Set(['/api/login', '/api/status']);
  app.addHook('onRequest', async (req, reply) => {
    const url = req.url.split('?')[0];
    if (url !== '/api/prep' && url !== '/api/status') noteUse(); // someone is using the app: background work waits
    if (!(url.startsWith('/api/') || url.startsWith('/hls/')) || OPEN.has(url)) return;
    const c = req.cookies.rm;
    if (!c || c.length !== 64 || !crypto.timingSafeEqual(Buffer.from(c), Buffer.from(token()))) {
      reply.code(401).send({ error: 'Login required' });
    }
  });

  app.post('/api/login', async (req, reply) => {
    const ip = req.ip;
    const recent = (failures.get(ip) || []).filter((t) => Date.now() - t < 10 * 60_000);
    if (recent.length >= 8) return reply.code(429).send({ error: 'Too many attempts. Wait 10 minutes.' });
    const pin = String(req.body?.pin ?? '');
    const ok = pin.length === config.pin.length && crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(config.pin));
    if (!ok) {
      recent.push(Date.now()); failures.set(ip, recent);
      return reply.code(401).send({ error: 'Wrong PIN' });
    }
    failures.delete(ip);
    reply.setCookie('rm', token(), { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 90 * 24 * 3600 });
    return { ok: true };
  });

  app.get('/api/status', async (req) => {
    const c = req.cookies.rm;
    const authed = !!c && c === token();
    return { authed, drive: await driveConnected(), driveName: DRIVE_NAME, pinLength: config.pin.length };
  });

  // ---------- helpers ----------
  const errOut = (reply, e) => {
    const code = e.statusCode || 500;
    if (code >= 500 && !(e instanceof HttpError)) console.error('[error]', e.message);
    return reply.code(code).send({ error: code >= 500 && !(e instanceof HttpError) ? 'Something went wrong' : e.message });
  };

  // Aborted when the browser goes away before we answered (e.g. scrolled past a thumbnail).
  const abortSignal = (req, reply) => {
    const ac = new AbortController();
    reply.raw.on('close', () => { if (!reply.raw.writableFinished && !reply.raw.headersSent) ac.abort(); });
    return ac.signal;
  };

  // Read-only file streaming with HTTP Range (instant seeking for MP4/MOV).
  async function sendFile(req, reply, abs, type, cache = 'private, max-age=86400') {
    const st = await fsp.stat(abs);
    const size = st.size;
    reply.header('Accept-Ranges', 'bytes').header('Content-Type', type).header('Cache-Control', cache);
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m) return reply.code(416).header('Content-Range', `bytes */${size}`).send();
      let start; let end;
      if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }
      else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
      if (start >= size || end < start) return reply.code(416).header('Content-Range', `bytes */${size}`).send();
      reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`).header('Content-Length', end - start + 1);
      return reply.send(fs.createReadStream(abs, { start, end, highWaterMark: 1 << 20 }));
    }
    reply.header('Content-Length', size);
    return reply.send(fs.createReadStream(abs, { highWaterMark: 1 << 20 }));
  }

  const progressFor = db.prepare('SELECT position, duration FROM progress WHERE path = ?');

  // ---------- browse ----------
  app.get('/api/list', async (req, reply) => {
    try {
      const { abs, rel } = await resolveSafe(req.query.path || '');
      const entries = await listDir(abs, rel);
      const withProgress = entries.map((e) => {
        if (e.kind !== 'video') return e;
        const p = progressFor.get(e.path);
        return p && p.duration ? { ...e, progress: Math.min(1, p.position / p.duration) } : e;
      });
      const parts = rel ? rel.split('/') : [];
      return { path: rel, name: parts.at(-1) || DRIVE_NAME, parent: parts.length ? parts.slice(0, -1).join('/') : null, entries: withProgress };
    } catch (e) { return errOut(reply, e); }
  });

  app.get('/api/info', async (req, reply) => {
    try {
      const { abs, rel } = await resolveSafe(req.query.path);
      const name = path.basename(rel);
      const info = await probe(abs);
      const parentRel = rel.split('/').slice(0, -1).join('/');
      const parent = await resolveSafe(parentRel);
      const siblings = await listDir(parent.abs, parent.rel);
      const videos = siblings.filter((e) => e.kind === 'video' || e.kind === 'audio');
      const i = videos.findIndex((e) => e.path === rel);
      const prog = progressFor.get(rel);
      return {
        path: rel, name, parent: parentRel, ...info,
        mode: canDirect(info, name) ? 'direct' : 'hls',
        external: externalSubs(siblings, name),
        next: i >= 0 && videos[i + 1] ? { path: videos[i + 1].path, name: videos[i + 1].name } : null,
        prev: i > 0 ? { path: videos[i - 1].path, name: videos[i - 1].name } : null,
        resume: prog && prog.position > 30 && prog.position < prog.duration * 0.95 ? prog.position : 0,
      };
    } catch (e) { return errOut(reply, e); }
  });

  // ---------- media bytes ----------
  app.get('/api/file', async (req, reply) => {
    try {
      const { abs } = await resolveSafe(req.query.path);
      return await sendFile(req, reply, abs, MIME[ext(abs)] || 'application/octet-stream');
    } catch (e) { return errOut(reply, e); }
  });

  // Preview routes: a corrupt or unreadable file just has no preview (404), not a server error.
  const aborted = (reply, e) => (e.message === 'aborted' ? reply.code(499).send()
    : /Command failed|ffmpeg|sips/i.test(e.message || '') ? reply.code(404).send({ error: 'No preview' })
    : errOut(reply, e));

  app.get('/api/thumb', async (req, reply) => {
    try {
      const { abs, rel } = await resolveSafe(req.query.path);
      const kind = kindOf(rel, false);
      if (kind !== 'image' && kind !== 'video') throw new HttpError(400, 'No thumbnail');
      const file = await thumbnail(abs, kind, req.query.w, abortSignal(req, reply));
      return await sendFile(req, reply, file, 'image/jpeg', 'private, max-age=604800');
    } catch (e) { return aborted(reply, e); }
  });

  app.get('/api/frame', async (req, reply) => {
    try {
      const { abs } = await resolveSafe(req.query.path);
      const file = await previewFrame(abs, req.query.t, abortSignal(req, reply));
      return await sendFile(req, reply, file, 'image/jpeg', 'private, max-age=604800');
    } catch (e) { return aborted(reply, e); }
  });

  app.get('/api/image', async (req, reply) => {
    try {
      const { abs } = await resolveSafe(req.query.path);
      const out = await displayImage(abs, abortSignal(req, reply));
      return await sendFile(req, reply, out.file, out.direct ? (MIME[ext(abs)] || 'image/jpeg') : 'image/jpeg', 'private, max-age=604800');
    } catch (e) { return aborted(reply, e); }
  });

  // Folder cover = a poster/folder image, else the first photo/video inside (2 levels deep).
  const coverCache = new Map();
  async function findCover(abs, rel, depth) {
    const entries = await listDir(abs, rel);
    const poster = entries.find((e) => e.kind === 'image' && /^(poster|folder|cover)\./i.test(e.name));
    if (poster) return poster;
    const media = entries.find((e) => e.kind === 'image') || entries.find((e) => e.kind === 'video');
    if (media) return media;
    if (depth <= 0) return null;
    for (const d of entries.filter((x) => x.kind === 'dir').slice(0, 4)) {
      const r = await resolveSafe(d.path);
      const found = await findCover(r.abs, r.rel, depth - 1);
      if (found) return found;
    }
    return null;
  }
  app.get('/api/cover', async (req, reply) => {
    try {
      const { abs, rel } = await resolveSafe(req.query.path || '');
      let item = coverCache.get(rel);
      const signal = abortSignal(req, reply);
      if (item === undefined) { item = await findCover(abs, rel, 2); coverCache.set(rel, item); }
      if (signal.aborted) return reply.code(499).send();
      if (!item) return reply.code(404).send({ error: 'No cover' });
      const r = await resolveSafe(item.path);
      let file;
      try { file = await thumbnail(r.abs, item.kind, 400, signal); }
      catch (e) { if (e?.message === 'aborted') throw e; coverCache.set(rel, null); return reply.code(404).send({ error: 'No cover' }); }
      return await sendFile(req, reply, file, 'image/jpeg', 'private, max-age=86400');
    } catch (e) { return aborted(reply, e); }
  });

  app.get('/api/subs', async (req, reply) => {
    try {
      const { abs } = await resolveSafe(req.query.path);
      const external = req.query.stream === undefined || req.query.stream === '';
      const stream = external ? undefined : Number(req.query.stream);
      if (!external && !Number.isInteger(stream)) throw new HttpError(400, 'Bad stream');
      const r = await subtitleVtt({ abs, stream, external, waitMs: req.query.partial ? 4000 : Infinity });
      if (r.file) return await sendFile(req, reply, r.file, 'text/vtt; charset=utf-8', 'private, max-age=86400');
      // Still reading a big file: send the cues found so far; the player asks again shortly.
      const text = await fsp.readFile(r.partial, 'utf8').catch(() => 'WEBVTT\n');
      return reply.header('x-partial', '1').header('cache-control', 'no-store').type('text/vtt; charset=utf-8').send(text);
    } catch (e) { return errOut(reply, e); }
  });

  // ---------- streaming sessions (HLS) ----------
  app.post('/api/play', async (req, reply) => {
    try {
      const { abs } = await resolveSafe(req.body?.path);
      const info = await probe(abs);
      if (req.body?.replace) await stopSession(String(req.body.replace));
      const burn = req.body?.burn == null || req.body.burn === '' ? null : Number(req.body.burn);
      return await startSession({ abs, info, start: Number(req.body?.start) || 0, audio: Number(req.body?.audio) || 0, burn });
    } catch (e) { return errOut(reply, e); }
  });
  app.post('/api/play/:sid/ping', async (req) => ({ ok: touch(req.params.sid) }));
  app.delete('/api/play/:sid', async (req) => { await stopSession(req.params.sid); return { ok: true }; });
  // Same, for navigator.sendBeacon (always a POST) when a tab closes.
  app.post('/api/play/:sid/stop', async (req) => { await stopSession(req.params.sid); return { ok: true }; });

  app.get('/hls/:sid/:file', async (req, reply) => {
    const r = await hlsFile(req.params.sid, req.params.file);
    if (r.status !== 200) return reply.code(r.status).send(r.error ? { error: r.error } : undefined);
    reply.header('Cache-Control', 'no-store');
    if (r.body) return reply.type(r.type).send(r.body);
    return sendFile(req, reply, r.file, r.type, 'no-store');
  });

  // ---------- progress / continue watching ----------
  app.post('/api/progress', async (req) => {
    const { path: p, position, duration } = req.body || {};
    if (typeof p !== 'string' || !Number.isFinite(position) || !Number.isFinite(duration)) return { ok: false };
    db.prepare('INSERT OR REPLACE INTO progress (path, position, duration, updated) VALUES (?, ?, ?, ?)')
      .run(p, position, duration, Date.now());
    return { ok: true };
  });

  app.get('/api/continue', async () => {
    const rows = db.prepare(`SELECT path, position, duration, updated FROM progress
      WHERE position > 30 AND position < duration * 0.95 ORDER BY updated DESC LIMIT 20`).all();
    return rows.map((r) => ({ ...r, name: path.basename(r.path), progress: r.position / r.duration }));
  });

  // ---------- search ----------
  app.get('/api/search', async (req) => ({
    results: search(req.query.q),
    index: { running: indexState.running, count: indexState.count, finishedAt: indexState.finishedAt, error: indexState.error },
  }));
  const indexThenWarm = async () => { await buildIndex(); warmState.finished = false; warmLoop(); };
  app.post('/api/reindex', async () => { indexThenWarm(); return { ok: true }; });
  app.get('/api/prep', async () => ({ done: warmState.done, total: warmState.total, running: warmState.running, finished: warmState.finished }));

  app.get('/api/debug/sessions', async () => sessionStats());

  // ---------- web app ----------
  if (fs.existsSync(DIST)) {
    await app.register(fastifyStatic, {
      root: DIST, prefix: '/', wildcard: true, index: false,
      setHeaders: (res, p) => {
        res.setHeader('Cache-Control', p.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    const sendIndex = (reply) => reply.type('text/html').header('Cache-Control', 'no-cache').send(fs.readFileSync(path.join(DIST, 'index.html')));
    app.get('/', (req, reply) => sendIndex(reply));
    app.setNotFoundHandler((req, reply) => {
      if (/^\/(api|hls|assets)\//.test(req.url) || /\.\w{2,5}(\?|$)/.test(req.url.split('#')[0])) return reply.code(404).send({ error: 'Not found' });
      return sendIndex(reply);
    });
  }

  // ---------- lifecycle ----------
  await resetHlsDir();
  const age = Date.now() - (indexState.finishedAt || 0);
  if (age > 12 * 3600_000 && (await driveConnected())) setTimeout(() => indexThenWarm(), 3000);
  else setTimeout(() => warmLoop(), 30_000); // also re-checks for new files (cached ones are skipped fast)
  setInterval(() => pruneCaches().catch(() => {}), 30 * 60_000).unref();
  setTimeout(() => pruneCaches().catch(() => {}), 60_000).unref();

  app.addHook('onClose', async () => { await stopAll(); });
  return { app, config };
}
