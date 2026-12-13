import { useEffect, useRef, useState } from 'react';
import { listFolder, listCache, media, nav, href, back, parentOf, fmtSize, fmtDate } from './lib.js';
import { Spinner } from './ui.jsx';
import { Icon } from './icons.jsx';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export default function Photo({ path }) {
  const parent = parentOf(path);
  const imagesOf = (d) => d.entries.filter((e) => e.kind === 'image');
  const [list, setList] = useState(() => (listCache.get(parent) ? imagesOf(listCache.get(parent)) : null));
  const [chrome, setChrome] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [t, setT] = useState({ x: 0, y: 0, s: 1 });
  const [drag, setDrag] = useState({ x: 0, y: 0 });
  const g = useRef({ pointers: new Map(), start: null, moved: false, lastTap: 0 });

  useEffect(() => { if (!list) listFolder(parent).then((d) => setList(imagesOf(d))).catch(() => setList([])); }, [parent]); // eslint-disable-line
  useEffect(() => { setLoaded(false); setT({ x: 0, y: 0, s: 1 }); setDrag({ x: 0, y: 0 }); }, [path]);

  const idx = list ? list.findIndex((e) => e.path === path) : -1;
  const cur = list?.[idx];
  const go = (d) => { const n = list?.[idx + d]; if (n) nav(href.photo(n.path), { replace: true }); };
  const close = () => back(href.folder(parent));

  // Preload neighbours so swiping feels instant.
  useEffect(() => {
    if (!list) return;
    [1, -1, 2].forEach((d) => { const n = list[idx + d]; if (n) { const im = new Image(); im.src = media.image(n.path); } });
  }, [idx, list]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---- gestures: swipe to change, pinch / double-tap to zoom, drag to pan, swipe down to close ----
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const onDown = (e) => {
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const P = g.current.pointers;
    P.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...P.values()];
    g.current.moved = false;
    if (pts.length === 2) g.current.start = { kind: 'pinch', d: dist(pts[0], pts[1]), s: t.s, x: t.x, y: t.y };
    else g.current.start = { kind: 'one', px: e.clientX, py: e.clientY, x: t.x, y: t.y };
  };
  const onMove = (e) => {
    const P = g.current.pointers;
    if (!P.has(e.pointerId)) return;
    P.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const st = g.current.start;
    if (!st) return;
    const pts = [...P.values()];
    if (st.kind === 'pinch' && pts.length === 2) {
      g.current.moved = true;
      setT((p) => ({ ...p, s: clamp(st.s * (dist(pts[0], pts[1]) / st.d), 1, 6) }));
    } else if (st.kind === 'one') {
      const dx = e.clientX - st.px; const dy = e.clientY - st.py;
      if (Math.abs(dx) + Math.abs(dy) > 6) g.current.moved = true;
      if (t.s > 1.02) setT((p) => ({ ...p, x: st.x + dx, y: st.y + dy }));
      else setDrag({ x: dx, y: Math.max(0, dy) * (Math.abs(dy) > Math.abs(dx) ? 1 : 0) });
    }
  };
  const onUp = (e) => {
    const P = g.current.pointers;
    P.delete(e.pointerId);
    const st = g.current.start;
    if (P.size > 0) { // one finger left after a pinch: continue as a pan
      const [p] = [...P.values()];
      g.current.start = { kind: 'one', px: p.x, py: p.y, x: t.x, y: t.y };
      return;
    }
    g.current.start = null;
    if (t.s <= 1.02) setT({ x: 0, y: 0, s: 1 });
    if (st?.kind === 'one' && t.s <= 1.02) {
      if (drag.y > 110) { close(); return; }
      if (drag.x < -60) go(1);
      else if (drag.x > 60) go(-1);
      setDrag({ x: 0, y: 0 });
    }
    if (!g.current.moved) {
      const now = Date.now();
      if (now - g.current.lastTap < 280) {
        g.current.lastTap = 0;
        setT((p) => (p.s > 1 ? { x: 0, y: 0, s: 1 } : { x: 0, y: 0, s: 2.5 }));
      } else {
        g.current.lastTap = now;
        setTimeout(() => { if (g.current.lastTap === now) setChrome((c) => !c); }, 290);
      }
    }
  };

  if (!list) return <div className="viewer center-screen"><Spinner /></div>;
  if (!cur) return <div className="viewer center-screen"><p>Photo not found.</p></div>;

  const fade = 1 - Math.min(drag.y / 400, 0.6);
  return (
    <div className="viewer" style={{ background: `rgba(0,0,0,${fade})` }}>
      <div className={`viewer-bar top ${chrome ? '' : 'hide'}`}>
        <button className="icon-btn" onClick={close} aria-label="Close"><Icon name="close" /></button>
        <div className="viewer-title">
          <div>{cur.name}</div>
          <div className="muted">{idx + 1} of {list.length}</div>
        </div>
        <a className="icon-btn" href={media.file(cur.path)} target="_blank" rel="noreferrer" aria-label="Open original"><Icon name="eye" /></a>
      </div>

      <div className="viewer-stage" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <div className="viewer-img" style={{
          transform: `translate(${t.x + drag.x}px, ${t.y + drag.y}px) scale(${t.s * (1 - Math.min(drag.y / 1600, 0.15))})`,
          transition: g.current.start ? 'none' : 'transform .22s ease',
        }}>
          <img className="ph-low" src={media.thumb(cur.path)} alt="" draggable={false} />
          <img className={`ph-full ${loaded ? 'on' : ''}`} key={cur.path} src={media.image(cur.path)} alt={cur.name}
            onLoad={() => setLoaded(true)} draggable={false} />
        </div>
        {!loaded && <div className="viewer-spin"><Spinner size={22} /></div>}
      </div>

      {idx > 0 && chrome && <button className="viewer-nav left" onClick={() => go(-1)} aria-label="Previous"><Icon name="back" /></button>}
      {idx < list.length - 1 && chrome && <button className="viewer-nav right" onClick={() => go(1)} aria-label="Next"><Icon name="chevron" /></button>}

      <div className={`viewer-bar bottom ${chrome ? '' : 'hide'}`}>
        <span className="muted">{fmtDate(cur.mtime)} · {fmtSize(cur.size)}</span>
      </div>
    </div>
  );
}
