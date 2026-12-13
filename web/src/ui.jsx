import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';
import { media, fmtSize, prettyName, href, nav, openItem } from './lib.js';

export function Spinner({ size = 28 }) {
  return <div className="spinner" style={{ width: size, height: size }} role="status" aria-label="Loading" />;
}

export function Empty({ icon = 'folder', title, text, action }) {
  return (
    <div className="empty">
      <Icon name={icon} size={40} stroke={1.5} />
      <h3>{title}</h3>
      {text && <p>{text}</p>}
      {action}
    </div>
  );
}

/** Image that fades in, and falls back to an icon if the server can't make a thumbnail. */
// One shared watcher: a preview starts downloading only when it is about to scroll into view.
const watchers = new Map();
const io = typeof IntersectionObserver !== 'undefined'
  ? new IntersectionObserver((list) => {
    for (const en of list) if (en.isIntersecting) { watchers.get(en.target)?.(); watchers.delete(en.target); io.unobserve(en.target); }
  }, { rootMargin: '300px 0px' })
  : null;

export function Thumb({ src, icon, alt = '', className = '' }) {
  const [state, setState] = useState('loading');
  const [near, setNear] = useState(!io);
  const box = useRef(null);
  const img = useRef(null);
  useEffect(() => {
    const el = box.current;
    if (!io || !el) return undefined;
    watchers.set(el, () => setNear(true));
    io.observe(el);
    return () => { watchers.delete(el); io.unobserve(el); };
  }, []);
  // Leaving the page cancels unfinished downloads, so the next page's pictures come first.
  useEffect(() => () => { const el = img.current; if (el && !el.complete) el.src = ''; }, []);
  return (
    <div ref={box} className={`thumb ${className} ${state}`}>
      {state !== 'error' && src && near && (
        <img ref={img} src={src} alt={alt} decoding="async"
          onLoad={() => setState('ok')} onError={() => setState('error')} draggable={false} />
      )}
      {(state !== 'ok' || !src) && <div className="thumb-fallback"><Icon name={icon} size={28} stroke={1.5} /></div>}
    </div>
  );
}

const KIND_ICON = { dir: 'folder', video: 'film', image: 'image', audio: 'music', sub: 'cc', other: 'file' };
const extOf = (n) => (n.includes('.') ? n.split('.').pop().toUpperCase() : '');

export function Card({ e, layout }) {
  const clickable = ['dir', 'video', 'image', 'audio'].includes(e.kind);
  const open = () => clickable && openItem(e);
  const src = e.kind === 'dir' ? media.cover(e.path) : (e.kind === 'video' || e.kind === 'image') ? media.thumb(e.path) : null;

  if (layout === 'list') {
    return (
      <button className={`row ${clickable ? '' : 'dim'}`} onClick={open} disabled={!clickable}>
        <Thumb src={src} icon={KIND_ICON[e.kind]} className={`row-thumb k-${e.kind}`} />
        <div className="row-text">
          <div className="row-title">{e.kind === 'dir' ? e.name : prettyName(e.name)}</div>
          <div className="row-sub">{e.kind === 'dir' ? 'Folder' : [extOf(e.name), fmtSize(e.size)].filter(Boolean).join(' · ')}</div>
          {e.progress > 0 && <div className="bar"><span style={{ width: `${e.progress * 100}%` }} /></div>}
        </div>
        {e.kind === 'dir' && <Icon name="chevron" size={18} className="muted" />}
      </button>
    );
  }

  if (layout === 'photo') {
    return (
      <button className="photo-cell" onClick={open} disabled={!clickable} aria-label={e.name}>
        <Thumb src={src} icon={KIND_ICON[e.kind]} />
        {e.kind === 'video' && <span className="badge-play"><Icon name="play" size={12} /></span>}
      </button>
    );
  }

  return (
    <button className={`card k-${e.kind} ${clickable ? '' : 'dim'}`} onClick={open} disabled={!clickable}>
      <div className="card-media">
        <Thumb src={src} icon={KIND_ICON[e.kind]} className={e.kind === 'video' ? 'r16x9' : e.kind === 'dir' ? 'r4x3' : 'r1x1'} />
        {e.kind === 'video' && <span className="badge">{extOf(e.name)}</span>}
        {e.progress > 0 && <div className="bar on-thumb"><span style={{ width: `${e.progress * 100}%` }} /></div>}
      </div>
      <div className="card-text">
        <div className="card-title">{e.kind === 'dir' ? e.name : prettyName(e.name)}</div>
        {e.kind !== 'dir' && <div className="card-sub">{fmtSize(e.size)}</div>}
      </div>
    </button>
  );
}

export function TopBar({ title, onBack, backLabel, right, sub }) {
  // The current page's back action, used by the edge-swipe gesture (Home Screen app).
  useEffect(() => {
    window.__rmBack = onBack || null;
    return () => { if (window.__rmBack === onBack) window.__rmBack = null; };
  }, [onBack]);
  return (
    <header className={`topbar ${onBack ? 'has-back' : ''}`}>
      {onBack ? (
        <button className="back-btn" onClick={onBack} aria-label={`Back to ${backLabel || 'previous'}`}>
          <Icon name="back" size={22} /><span>{backLabel || 'Back'}</span>
        </button>
      ) : <div className="brand-dot" />}
      <div className="topbar-title">
        <h1>{title}</h1>
        {sub && <div className="topbar-sub">{sub}</div>}
      </div>
      {right && <div className="topbar-right">{right}</div>}
    </header>
  );
}

export function Crumbs({ path }) {
  const parts = path ? path.split('/') : [];
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <button onClick={() => nav(href.home())} aria-label="Home"><Icon name="home" size={15} /></button>
      {parts.map((p, i) => {
        const to = parts.slice(0, i + 1).join('/');
        const last = i === parts.length - 1;
        return (
          <span key={to} className="crumb">
            <Icon name="chevron" size={12} className="muted" />
            <button className={last ? 'current' : ''} onClick={() => !last && nav(href.folder(to))}>{p}</button>
          </span>
        );
      })}
    </nav>
  );
}
