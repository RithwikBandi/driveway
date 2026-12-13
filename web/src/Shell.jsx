import { useEffect, useState } from 'react';
import { listFolder, listCache, nav, href, parentOf, driveName } from './lib.js';
import { Icon } from './icons.jsx';

/*
 * App frame for Home, folders and search (the player and photo viewer stay full screen).
 * Wide screens (iPad landscape, Mac): a Finder-style sidebar with the drive's folders.
 * Phones and iPad portrait: a bottom tab bar (Home, Folders, Search); Folders opens a sheet.
 */
export default function Shell({ route, children }) {
  const [root, setRoot] = useState(listCache.get('') || null);
  const [sheet, setSheet] = useState(false);
  useEffect(() => { listFolder('').then(setRoot).catch(() => {}); }, []);
  useEffect(() => { setSheet(false); }, [route.name, route.arg]);
  useSwipeBack();

  const dirs = root?.entries.filter((e) => e.kind === 'dir') || [];
  const top = route.name === 'folder' ? route.arg.split('/')[0] : null;
  let last = '';
  try { last = localStorage.getItem('rm.lastFolder') || ''; } catch { /* private mode */ }

  const item = (key, icon, label, on, onClick, sub) => (
    <button key={key} className={`side-item ${on ? 'on' : ''}`} onClick={onClick}>
      <Icon name={icon} size={18} />
      <span className="side-label">{label}{sub && <small>{sub}</small>}</span>
    </button>
  );
  const folders = dirs.map((d) => item(d.path, 'folder', d.name, top === d.name, () => nav(href.folder(d.path))));

  return (
    <div className="app">
      <aside className="side" aria-label="Sidebar">
        <div className="side-brand"><span className="brand-dot" />Driveway</div>
        {item('home', 'home', 'Home', route.name === 'home', () => nav(href.home()))}
        {item('search', 'search', 'Search', route.name === 'search', () => nav(href.search()))}
        <div className="side-h">{driveName()}</div>
        {folders}
      </aside>

      {children}

      <nav className="tabbar" aria-label="Main">
        <button className={`tab ${route.name === 'home' ? 'on' : ''}`} onClick={() => nav(href.home())}>
          <Icon name="home" size={22} /><span>Home</span>
        </button>
        <button className={`tab ${route.name === 'folder' ? 'on' : ''}`} onClick={() => setSheet(true)}>
          <Icon name="folder" size={22} /><span>Folders</span>
        </button>
        <button className={`tab ${route.name === 'search' ? 'on' : ''}`} onClick={() => nav(href.search())}>
          <Icon name="search" size={22} /><span>Search</span>
        </button>
      </nav>

      {sheet && (
        <div className="fsheet-bg" onClick={() => setSheet(false)}>
          <div className="fsheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Folders">
            <div className="fsheet-grab" />
            {last && route.arg !== last && (
              <>
                <div className="side-h">Continue browsing</div>
                {item('last', 'folder', last.split('/').pop(), false, () => nav(href.folder(last)), parentOf(last) || driveName())}
              </>
            )}
            <div className="side-h">{driveName()}</div>
            {folders}
          </div>
        </div>
      )}
    </div>
  );
}

/* Home Screen app has no Safari swipe-back: swipe right from the left edge to go back. */
function useSwipeBack() {
  useEffect(() => {
    const standalone = window.navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;
    if (!standalone) return undefined;
    let x0 = null; let y0 = 0;
    const start = (e) => { const t = e.touches[0]; x0 = t.clientX < 24 ? t.clientX : null; y0 = t.clientY; };
    const end = (e) => {
      if (x0 == null) return;
      const t = e.changedTouches[0];
      if (t.clientX - x0 > 80 && Math.abs(t.clientY - y0) < 60) window.__rmBack?.();
      x0 = null;
    };
    window.addEventListener('touchstart', start, { passive: true });
    window.addEventListener('touchend', end, { passive: true });
    return () => { window.removeEventListener('touchstart', start); window.removeEventListener('touchend', end); };
  }, []);
}
