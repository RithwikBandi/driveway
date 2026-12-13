import { useCallback, useEffect, useRef, useState } from 'react';
import { api, media, nav, href, back, fmtTime, prettyName, showName, audioLabel, subLabel, pref, parentOf } from './lib.js';
import { Spinner } from './ui.jsx';
import { Icon, Skip } from './icons.jsx';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
// Apple's own HLS player (iPhone, iPad, Mac Safari) is the best; other browsers use hls.js.
// Chrome's newer built-in HLS support is skipped on purpose: it fails on converted streams.
const useNativeHls = (v) => {
  const native = !!v.canPlayType('application/vnd.apple.mpegurl');
  if (native && !window.chrome) return true; // Safari on iPhone, iPad, Mac
  return native && !window.MediaSource && !window.ManagedMediaSource; // nothing else available
};

function parseVtt(txt) {
  const ts = (s) => { const p = s.trim().split(':').map(parseFloat); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
  const cues = [];
  for (const block of txt.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const text = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/\\N/g, '\n').trim();
    if (text) cues.push({ start: ts(a), end: ts(b.trim().split(/\s+/)[0]), text });
  }
  return cues.sort((x, y) => x.start - y.start);
}

export default function Player({ path }) {
  const vref = useRef(null);
  const wrapRef = useRef(null);
  const seekRef = useRef(null);
  const hlsRef = useRef(null);
  const sess = useRef({ sid: null, offset: 0, mode: 'direct' });
  const infoRef = useRef(null);
  const pendingSeek = useRef(null);
  const loadToken = useRef(0);
  const retries = useRef(0);
  const rateRef = useRef(1);
  const audioRef = useRef(0);
  const startedRef = useRef(false);
  const dragRef = useRef(null);

  const [info, setInfo] = useState(null);
  const [err, setErr] = useState('');
  const [absT, setAbsT] = useState(0);
  const [bufT, setBufT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [started, setStarted] = useState(false);
  const [needTap, setNeedTap] = useState(false);
  const [ui, setUi] = useState(true);
  const [menu, setMenu] = useState(null);
  const [rate, setRate] = useState(1);
  const [audioN, setAudioN] = useState(0);
  const [subKey, setSubKey] = useState('off');
  const [cues, setCues] = useState([]);
  const [subMsg, setSubMsg] = useState('');
  const subToken = useRef(0);
  const burnRef = useRef(null); // picture subtitle track drawn onto the video by the Mac
  const [drag, setDrag] = useState(null);
  const [toast, setToast] = useState('');
  const [ripple, setRipple] = useState(null);
  const [countdown, setCountdown] = useState(null);
  const [isFull, setIsFull] = useState(false);
  const [mode, setMode] = useState('');

  const dur = info?.duration || 0;
  // A jump that needs a new stream waits 0.35 s, so several quick taps (+10 +10 +10) become one.
  const jumpTimer = useRef(null);
  const jumpTo = useRef(null);
  const absNow = () => jumpTo.current ?? (sess.current.offset + (vref.current?.currentTime || 0));

  const toastTimer = useRef(null);
  const flash = (msg, ms = 1800) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), ms);
  };

  const destroyHls = () => { hlsRef.current?.destroy(); hlsRef.current = null; };

  // ---------- source loading ----------
  const loadSource = useCallback(async (t, aN) => {
    const v = vref.current; const inf = infoRef.current;
    if (!v || !inf) return;
    const token = ++loadToken.current;
    setWaiting(true);
    setErr('');
    if (inf.mode === 'direct') {
      sess.current = { sid: null, offset: 0, mode: 'direct' };
      setMode('direct');
      if (!v.src || !v.src.includes('/api/file')) { destroyHls(); v.src = media.file(inf.path); pendingSeek.current = t; }
      else v.currentTime = t;
      return;
    }
    try {
      const r = await api.play(inf.path, t, aN, sess.current.sid, burnRef.current);
      if (token !== loadToken.current) { api.stop(r.sid); return; }
      sess.current = { sid: r.sid, offset: r.offset, mode: r.mode, keep: r.keepBehind || 180 };
      setMode(r.mode);
      setAbsT(r.offset);
      pendingSeek.current = 0;
      const src = `/hls/${r.sid}/index.m3u8`;
      if (useNativeHls(v)) { destroyHls(); v.src = src; }
      else {
        const Hls = (await import('hls.js')).default;
        if (token !== loadToken.current) return;
        destroyHls();
        const h = new Hls({
          startPosition: 0, maxBufferLength: 90, maxMaxBufferLength: 180, backBufferLength: 120,
          manifestLoadingTimeOut: 30000, levelLoadingTimeOut: 30000, fragLoadingTimeOut: 30000,
        });
        h.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) onFatal(); });
        h.loadSource(src);
        h.attachMedia(v);
        hlsRef.current = h;
      }
    } catch (e) {
      if (token === loadToken.current) { setErr(e.message || 'Could not start playback'); setWaiting(false); }
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function onFatal() {
    if (!startedRef.current) return;
    if (retries.current < 3) { retries.current++; loadSource(absNow(), audioRef.current); }
    else { setErr('Playback stopped. Tap retry.'); setWaiting(false); }
  }

  // ---------- open a file ----------
  useEffect(() => {
    let on = true;
    setInfo(null); setErr(''); setStarted(false); startedRef.current = false; setNeedTap(false); setMode('');
    clearTimeout(jumpTimer.current); jumpTo.current = null;
    burnRef.current = null;
    subToken.current++; setCues([]); setSubKey('off'); setMenu(null); setCountdown(null); setAbsT(0); setBufT(0); setPlaying(false);
    retries.current = 0;
    infoRef.current = null;
    api.info(path).then((inf) => {
      if (!on) return;
      infoRef.current = inf;
      // Preferred audio language (remembered), else the file's default track.
      const want = pref.get('rm.audioLang', null);
      let n = inf.audios.findIndex((a) => want && a.lang === want);
      if (n < 0) n = Math.max(0, inf.audios.findIndex((a) => a.default));
      setAudioN(n); audioRef.current = n;
      setAbsT(inf.resume || 0);
      setInfo(inf);
      const auto = sessionStorage.getItem('rm.autoplay') === path;
      sessionStorage.removeItem('rm.autoplay');
      if (auto) begin(0, inf, n);
    }).catch((e) => on && setErr(e.message));
    return () => {
      on = false;
      loadToken.current++;
      saveProgress();
      if (sess.current.sid) api.stop(sess.current.sid);
      sess.current = { sid: null, offset: 0, mode: 'direct' };
      destroyHls();
      const v = vref.current;
      if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  function begin(t, inf = infoRef.current, n = audioRef.current) {
    const v = vref.current;
    if (!inf || !v) return;
    // Pick subtitles first: a picture subtitle changes how the stream is made.
    autoSubs(inf);
    // Start playback inside the tap itself: iPhone/iPad only allow sound after a user gesture.
    if (inf.mode === 'direct') {
      sess.current = { sid: null, offset: 0, mode: 'direct' };
      setMode('direct');
      v.src = media.file(inf.path); pendingSeek.current = t;
      v.play().catch(() => {});
      setWaiting(true);
    } else {
      v.play().catch(() => {});
      loadSource(t, n);
    }
    setStarted(true); startedRef.current = true;
    setUi(true);
  }

  // ---------- subtitles ----------
  const subOptions = info ? [
    ...info.subs.filter((s) => s.supported).map((s) => ({ key: `i${s.index}`, url: media.subs(info.path, s.index), lang: s.lang, label: subLabel(s) })),
    ...info.external.map((s) => ({ key: `e${s.path}`, url: media.subs(s.path), lang: s.lang, label: subLabel(s) })),
    // Blu-ray / DVD picture subtitles: the Mac draws them onto the video (not for direct-play files).
    ...(info.mode === 'direct' ? [] : info.subs.filter((s) => s.picture).map((s) => ({ key: `p${s.index}`, burn: s.index, lang: s.lang, label: subLabel(s) }))),
  ] : [];

  // reload: restart the stream when switching to/from a picture subtitle (false before it starts).
  async function chooseSub(opt, { reload = true } = {}) {
    setMenu(null);
    const burn = opt?.burn ?? null;
    if (burn !== burnRef.current) {
      burnRef.current = burn;
      if (reload && startedRef.current && sess.current.mode !== 'direct') loadSource(absNow(), audioRef.current);
    }
    if (!opt) { subToken.current++; setSubKey('off'); setCues([]); setSubMsg(''); pref.set('rm.subLang', null); return; }
    if (burn != null) { subToken.current++; setSubKey(opt.key); setCues([]); setSubMsg(''); pref.set('rm.subLang', opt.lang || 'on'); return; }
    setSubKey(opt.key); setCues([]);
    setSubMsg('Loading subtitles…');
    pref.set('rm.subLang', opt.lang || 'on');
    const token = ++subToken.current;
    try {
      // A big film's subtitles are read in the background the first time: show the cues found
      // so far right away and top them up until the whole track is ready (then it is cached).
      for (;;) {
        const r = await fetch(`${opt.url}&partial=1`, { credentials: 'same-origin' });
        if (token !== subToken.current) return;
        if (!r.ok) throw new Error();
        const list = parseVtt(await r.text());
        setCues(list);
        if (r.headers.get('x-partial') !== '1') break;
        if (list.length) setSubMsg('');
        await new Promise((res) => setTimeout(res, 8000));
        if (token !== subToken.current) return;
      }
      setSubMsg('');
    } catch {
      if (token !== subToken.current) return;
      setSubMsg('Subtitles could not be loaded'); setTimeout(() => setSubMsg(''), 2500);
    }
  }

  function autoSubs(inf) {
    const want = pref.get('rm.subLang', null);
    if (!want) return;
    const opts = [
      ...inf.subs.filter((s) => s.supported && !s.forced).map((s) => ({ key: `i${s.index}`, url: media.subs(inf.path, s.index), lang: s.lang })),
      ...inf.external.map((s) => ({ key: `e${s.path}`, url: media.subs(s.path), lang: s.lang })),
    ];
    // Text first (instant, no conversion); a picture subtitle only when no text track matches.
    const pics = inf.mode === 'direct' ? [] : inf.subs.filter((s) => s.picture && !s.forced).map((s) => ({ key: `p${s.index}`, burn: s.index, lang: s.lang }));
    const match = (list) => list.find((o) => o.lang === want) || (want === 'on' ? list[0] : null);
    const pick = match(opts) || match(pics);
    if (pick) chooseSub(pick, { reload: false });
  }

  const activeCues = cues.length
    ? [...new Set(cues.filter((c) => absT >= c.start && absT < c.end).map((c) => c.text))]
    : [];

  // ---------- controls ----------
  function seekTo(T) {
    const v = vref.current; if (!v || !infoRef.current) return;
    const d = infoRef.current.duration || 0;
    T = clamp(T, 0, d ? d - 0.5 : T);
    setAbsT(T);
    setCountdown(null);
    if (sess.current.mode === 'direct') { jumpTo.current = null; v.currentTime = T; return; }
    const rel = T - sess.current.offset;
    // Ready on the Mac: everything up to what ffmpeg has made so far, and back as far as the
    // pieces it keeps behind you (a margin is left for pieces being cleaned up). Inside that
    // window a jump is instant; outside it, a fresh stream starts right at the new time.
    const end = v.seekable.length ? v.seekable.end(v.seekable.length - 1) : 0;
    const keptFrom = Math.max(0, v.currentTime - (sess.current.keep - 30));
    clearTimeout(jumpTimer.current);
    if (rel >= keptFrom && rel <= end - 1) { jumpTo.current = null; v.currentTime = rel; return; }
    jumpTo.current = T;
    jumpTimer.current = setTimeout(() => { jumpTo.current = null; loadSource(T, audioRef.current); }, 350);
  }
  const skip = (d) => { seekTo(absNow() + d); setRipple({ d, k: Date.now() }); };
  function togglePlay() {
    const v = vref.current; if (!v) return;
    if (!startedRef.current) { if (infoRef.current) begin(infoRef.current.resume || 0); return; }
    if (v.paused) v.play().catch(() => setNeedTap(true)); else v.pause();
  }
  const chooseAudio = (n) => {
    setMenu(null);
    if (n === audioRef.current) return;
    setAudioN(n); audioRef.current = n;
    pref.set('rm.audioLang', infoRef.current.audios[n]?.lang || null);
    flash(`Audio: ${audioLabel(infoRef.current.audios[n]).main}`);
    loadSource(absNow(), n);
  };
  const chooseRate = (r) => { setMenu(null); setRate(r); rateRef.current = r; if (vref.current) vref.current.playbackRate = r; };

  function toggleFull() {
    const w = wrapRef.current; const v = vref.current;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) { (document.exitFullscreen || document.webkitExitFullscreen)?.call(document); return; }
    if (w.requestFullscreen) w.requestFullscreen().then(() => screen.orientation?.lock?.('landscape').catch(() => {})).catch(() => v.webkitEnterFullscreen?.());
    else if (w.webkitRequestFullscreen) w.webkitRequestFullscreen();
    else v.webkitEnterFullscreen?.();
  }
  const canPip = typeof document !== 'undefined' && (document.pictureInPictureEnabled || 'webkitSetPresentationMode' in HTMLVideoElement.prototype);
  function pip() {
    const v = vref.current;
    if (document.pictureInPictureElement) document.exitPictureInPicture();
    else if (v.requestPictureInPicture) v.requestPictureInPicture().catch(() => {});
    else v.webkitSetPresentationMode?.('picture-in-picture');
  }

  function goNext() {
    const inf = infoRef.current;
    if (!inf?.next) return;
    sessionStorage.setItem('rm.autoplay', inf.next.path);
    nav(href.video(inf.next.path), { replace: true });
  }

  // Save progress + keep the stream alive.
  function saveProgress() {
    const inf = infoRef.current;
    if (!inf || !startedRef.current || !inf.duration) return;
    const t = absNow();
    if (t > 5) api.progress(inf.path, t, inf.duration);
  }

  // ---------- video element events ----------
  useEffect(() => {
    const v = vref.current; if (!v) return;
    const on = (ev, fn) => { v.addEventListener(ev, fn); return () => v.removeEventListener(ev, fn); };
    const offs = [
      on('loadedmetadata', () => {
        if (pendingSeek.current != null) { try { v.currentTime = pendingSeek.current; } catch { /* */ } pendingSeek.current = null; }
        v.playbackRate = rateRef.current;
        if (startedRef.current) v.play().catch(() => setNeedTap(true));
      }),
      on('timeupdate', () => {
        if (dragRef.current == null) setAbsT(absNow());
        const b = v.buffered;
        for (let i = 0; i < b.length; i++) {
          if (b.start(i) <= v.currentTime + 0.5 && b.end(i) >= v.currentTime) { setBufT(sess.current.offset + b.end(i)); break; }
        }
      }),
      on('playing', () => { setPlaying(true); setWaiting(false); setNeedTap(false); retries.current = 0; }),
      on('pause', () => { setPlaying(false); saveProgress(); }),
      on('waiting', () => setWaiting(true)),
      on('canplay', () => setWaiting(false)),
      on('ended', () => {
        setPlaying(false);
        const inf = infoRef.current;
        if (!inf) return;
        if (inf.duration && absNow() < inf.duration - 8 && sess.current.mode !== 'direct') { loadSource(absNow(), audioRef.current); return; }
        if (inf.duration) api.progress(inf.path, inf.duration, inf.duration);
        if (inf.next) setCountdown(8);
        setUi(true);
      }),
      on('error', () => {
        if (!startedRef.current) return;
        if (sess.current.mode === 'direct') { setErr('This file could not be played.'); setWaiting(false); }
        else if (!hlsRef.current) onFatal();
      }),
    ];
    return () => offs.forEach((f) => f());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Next-episode countdown.
  useEffect(() => {
    if (countdown == null) return;
    if (countdown <= 0) { goNext(); return; }
    const t = setTimeout(() => setCountdown((c) => (c == null ? null : c - 1)), 1000);
    return () => clearTimeout(t);
  }, [countdown]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const a = setInterval(() => { if (vref.current && !vref.current.paused) saveProgress(); }, 10_000);
    const b = setInterval(() => { if (sess.current.sid) api.ping(sess.current.sid); }, 20_000);
    const vis = () => { if (document.visibilityState === 'hidden') saveProgress(); };
    document.addEventListener('visibilitychange', vis);
    // Tab closed or page left: save the position and stop the Mac's ffmpeg straight away
    // (otherwise it runs until it notices 90 s without requests).
    const hide = () => {
      saveProgress();
      if (sess.current.sid) navigator.sendBeacon?.(`/api/play/${sess.current.sid}/stop`);
    };
    window.addEventListener('pagehide', hide);
    return () => { clearInterval(a); clearInterval(b); document.removeEventListener('visibilitychange', vis); window.removeEventListener('pagehide', hide); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-hide controls while playing.
  useEffect(() => {
    if (!ui || !playing || menu || drag != null) return;
    const t = setTimeout(() => setUi(false), 3200);
    return () => clearTimeout(t);
  }, [ui, playing, menu, drag]);

  useEffect(() => {
    const f = () => setIsFull(!!(document.fullscreenElement || document.webkitFullscreenElement));
    document.addEventListener('fullscreenchange', f); document.addEventListener('webkitfullscreenchange', f);
    return () => { document.removeEventListener('fullscreenchange', f); document.removeEventListener('webkitfullscreenchange', f); };
  }, []);

  // Keyboard (Mac / iPad with keyboard).
  useEffect(() => {
    const k = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'ArrowRight') skip(10);
      else if (e.key === 'ArrowLeft') skip(-10);
      else if (e.key === 'f') toggleFull();
      else if (e.key === 'm' && vref.current) vref.current.muted = !vref.current.muted;
      else if (e.key === 'Escape' && menu) setMenu(null);
      else return;
      setUi(true);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  // ---------- gestures on the video surface ----------
  const tap = useRef({ t: 0, timer: null });
  function onSurfaceUp(e) {
    if (menu) { setMenu(null); return; }
    if (!startedRef.current) return;
    if (e.pointerType === 'mouse') { togglePlay(); setUi(true); return; }
    const rect = wrapRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const now = Date.now();
    if (now - tap.current.t < 300) {
      clearTimeout(tap.current.timer);
      tap.current.t = now; // repeated double-taps keep skipping
      if (x < 0.4) skip(-10); else if (x > 0.6) skip(10); else togglePlay();
      return;
    }
    tap.current.t = now;
    tap.current.timer = setTimeout(() => setUi((u) => !u), 300);
  }

  // ---------- seek bar ----------
  const posToTime = (clientX) => {
    const r = seekRef.current.getBoundingClientRect();
    return clamp((clientX - r.left) / r.width, 0, 1) * dur;
  };
  const onSeekDown = (e) => {
    if (!dur) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const T = posToTime(e.clientX); dragRef.current = T; setDrag(T);
  };
  const onSeekMove = (e) => { if (dragRef.current == null) return; const T = posToTime(e.clientX); dragRef.current = T; setDrag(T); };
  const onSeekUp = () => { if (dragRef.current == null) return; const T = dragRef.current; dragRef.current = null; setDrag(null); seekTo(T); };

  // ---------- render ----------
  const shownT = drag ?? absT;
  const pct = dur ? clamp((shownT / dur) * 100, 0, 100) : 0;
  const bufPct = dur ? clamp((bufT / dur) * 100, 0, 100) : 0;
  const v = info?.video;
  const quality = v ? `${v.width >= 3200 || v.height >= 2000 ? '4K' : v.width >= 1800 || v.height >= 1000 ? '1080p' : v.width >= 1200 || v.height >= 700 ? '720p' : `${v.height}p`} · ${v.codec === 'hevc' ? 'HEVC' : v.codec.toUpperCase()}` : 'Audio';
  const modeLabel = !mode ? '' : mode === 'direct' ? 'Direct' : mode === 'transcode' ? 'Converting live' : 'Streaming';
  const showControls = ui || !playing || !started || !!menu;
  const nearEnd = info?.next && dur && absT > dur - 45;

  return (
    <div className={`player ${showControls ? 'ui-on' : 'ui-off'}`} ref={wrapRef}
      onPointerMove={(e) => { if (e.pointerType === 'mouse') setUi(true); }}>
      <video ref={vref} playsInline preload="metadata" className="player-video"
        poster={info && v && !started ? media.frame(info.path, info.resume || Math.min(dur * 0.1, 300)) : undefined} />

      <div className="player-surface" onPointerUp={onSurfaceUp} onDoubleClick={() => { if (!('ontouchstart' in window)) toggleFull(); }} />

      {ripple && <div key={ripple.k} className={`ripple ${ripple.d < 0 ? 'left' : 'right'}`}>{ripple.d < 0 ? '−10s' : '+10s'}</div>}

      {activeCues.length > 0 && <div className="subs">{activeCues.map((t, i) => <span key={i}>{t}</span>)}</div>}
      {(subMsg || toast) && <div className="toast">{subMsg || toast}</div>}

      {/* Top bar */}
      <div className="p-top">
        <button className="icon-btn" onClick={() => back(href.folder(info?.parent ?? parentOf(path)))} aria-label="Back"><Icon name="back" /></button>
        <div className="p-title">
          <div className="p-name">{info ? prettyName(info.name) : ''}</div>
          {info && <div className="p-meta">{[showName(info.path), quality, modeLabel].filter(Boolean).join(' · ')}</div>}
        </div>
      </div>

      {/* Start screen */}
      {info && !started && !err && (
        <div className="p-start">
          {info.resume > 0 ? (
            <>
              <button className="btn primary big" onClick={() => begin(info.resume)}><Icon name="play" size={18} /> Resume from {fmtTime(info.resume)}</button>
              <button className="btn ghost" onClick={() => begin(0)}>Start from beginning</button>
            </>
          ) : (
            <button className="p-bigplay" onClick={() => begin(0)} aria-label="Play"><Icon name="play" size={40} /></button>
          )}
          <div className="p-start-meta">{fmtTime(dur)} · {info.audios.length > 1 ? `${info.audios.length} audio tracks` : quality}{subOptions.length ? ' · Subtitles' : ''}</div>
        </div>
      )}
      {!info && !err && <div className="p-center"><Spinner size={36} /></div>}

      {/* Center controls */}
      {started && !err && (
        <div className="p-center">
          <button className="p-skip" onClick={() => skip(-10)} aria-label="Back 10 seconds"><Skip dir={-1} /></button>
          {waiting && !needTap ? <div className="p-play busy"><Spinner size={38} /></div> : (
            <button className="p-play" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
              <Icon name={playing ? 'pause' : 'play'} size={34} />
            </button>
          )}
          <button className="p-skip" onClick={() => skip(10)} aria-label="Forward 10 seconds"><Skip dir={1} /></button>
        </div>
      )}

      {err && (
        <div className="p-center col">
          <p className="p-err">{err}</p>
          <button className="btn" onClick={() => { retries.current = 0; setErr(''); if (startedRef.current) loadSource(absNow(), audioRef.current); else if (infoRef.current) begin(infoRef.current.resume || 0); }}>Retry</button>
        </div>
      )}

      {/* Bottom */}
      {started && info && (
        <div className="p-bottom">
          {nearEnd && countdown == null && (
            <button className="btn next-ep" onClick={goNext}><Icon name="next" size={16} /> Next: {prettyName(info.next.name)}</button>
          )}
          <div className="seek" ref={seekRef} onPointerDown={onSeekDown} onPointerMove={onSeekMove} onPointerUp={onSeekUp} onPointerCancel={onSeekUp}>
            <div className="seek-track">
              <div className="seek-buf" style={{ width: `${bufPct}%` }} />
              <div className="seek-fill" style={{ width: `${pct}%` }} />
              <div className="seek-knob" style={{ left: `${pct}%` }} />
            </div>
            {drag != null && (
              <div className="seek-preview" style={{ left: `clamp(70px, ${pct}%, calc(100% - 70px))` }}>
                {v && <img src={media.frame(info.path, drag)} alt="" />}
                <span>{fmtTime(drag)}</span>
              </div>
            )}
          </div>
          <div className="p-row">
            <span className="p-time">{fmtTime(shownT)} <span className="muted">/ {fmtTime(dur)}</span></span>
            <div className="p-btns">
              {info.audios.length > 1 && <button className="icon-btn" onClick={() => setMenu('audio')} aria-label="Audio"><Icon name="audio" /></button>}
              {subOptions.length > 0 && <button className={`icon-btn ${subKey !== 'off' ? 'active' : ''}`} onClick={() => setMenu('subs')} aria-label="Subtitles"><Icon name="cc" /></button>}
              <button className="icon-btn txt" onClick={() => setMenu('speed')} aria-label="Speed">{rate}×</button>
              {info.next && <button className="icon-btn" onClick={goNext} aria-label="Next episode"><Icon name="next" /></button>}
              {canPip && v && <button className="icon-btn" onClick={pip} aria-label="Picture in picture"><Icon name="pip" /></button>}
              <button className="icon-btn" onClick={toggleFull} aria-label="Fullscreen"><Icon name={isFull ? 'exitFull' : 'fullscreen'} /></button>
            </div>
          </div>
        </div>
      )}

      {countdown != null && info?.next && (
        <div className="upnext">
          <div className="muted">Up next in {countdown}s</div>
          <div className="upnext-name">{prettyName(info.next.name)}</div>
          <div className="upnext-btns">
            <button className="btn primary" onClick={goNext}><Icon name="play" size={16} /> Play now</button>
            <button className="btn ghost" onClick={() => setCountdown(null)}>Cancel</button>
          </div>
        </div>
      )}

      {/* Menus */}
      {menu && info && (
        <div className="sheet-backdrop" onPointerUp={(e) => { if (e.target === e.currentTarget) setMenu(null); }}>
          <div className="sheet" role="dialog" aria-label={menu}>
            <div className="sheet-head">
              <h3>{menu === 'audio' ? 'Audio' : menu === 'subs' ? 'Subtitles' : 'Playback speed'}</h3>
              <button className="icon-btn" onClick={() => setMenu(null)} aria-label="Close"><Icon name="close" /></button>
            </div>
            <div className="sheet-body">
              {menu === 'audio' && info.audios.map((a) => {
                const l = audioLabel(a);
                return (
                  <button key={a.index} className={`opt ${a.n === audioN ? 'on' : ''}`} onClick={() => chooseAudio(a.n)}>
                    <div><div>{l.main}</div><div className="muted">{l.sub}</div></div>
                    {a.n === audioN && <Icon name="check" size={18} />}
                  </button>
                );
              })}
              {menu === 'subs' && (
                <>
                  <button className={`opt ${subKey === 'off' ? 'on' : ''}`} onClick={() => chooseSub(null)}>
                    <div>Off</div>{subKey === 'off' && <Icon name="check" size={18} />}
                  </button>
                  {subOptions.map((o) => (
                    <button key={o.key} className={`opt ${subKey === o.key ? 'on' : ''}`} onClick={() => chooseSub(o)}>
                      <div><div>{o.label.main}</div><div className="muted">{o.label.sub}</div></div>
                      {subKey === o.key && <Icon name="check" size={18} />}
                    </button>
                  ))}
                  <div className="sheet-note">The first time on a big file, subtitles can take up to a minute to prepare. After that they load instantly.</div>
                </>
              )}
              {menu === 'speed' && SPEEDS.map((r) => (
                <button key={r} className={`opt ${r === rate ? 'on' : ''}`} onClick={() => chooseRate(r)}>
                  <div>{r === 1 ? 'Normal' : `${r}×`}</div>{r === rate && <Icon name="check" size={18} />}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
