import { useEffect, useRef, useState } from 'react';
import { api, nav, href, back, openItem, media, parentOf, driveName } from './lib.js';
import { Thumb, Spinner, Empty } from './ui.jsx';
import { Icon } from './icons.jsx';

const KIND_ICON = { dir: 'folder', video: 'film', image: 'image', audio: 'music' };

export default function Search({ initial }) {
  useEffect(() => { const b = () => back(href.home()); window.__rmBack = b; return () => { if (window.__rmBack === b) window.__rmBack = null; }; }, []);
  const [q, setQ] = useState(initial);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      if (q !== initial) nav(href.search(q), { replace: true });
      setBusy(true);
      api.search(q).then(setRes).catch(() => {}).finally(() => setBusy(false));
    }, 220);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh while the index is still being built.
  useEffect(() => {
    if (!res?.index?.running) return;
    const t = setTimeout(() => api.search(q).then(setRes).catch(() => {}), 3000);
    return () => clearTimeout(t);
  }, [res]); // eslint-disable-line react-hooks/exhaustive-deps

  const idx = res?.index;
  return (
    <div className="page">
      <div className="search-head">
        <button className="icon-btn" onClick={() => back(href.home())} aria-label="Back"><Icon name="back" /></button>
        <div className="search-box">
          <Icon name="search" size={18} />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the whole drive"
            enterKeyHint="search" autoCapitalize="off" autoCorrect="off" spellCheck="false" />
          {q && <button className="icon-btn sm" onClick={() => setQ('')} aria-label="Clear"><Icon name="close" size={16} /></button>}
        </div>
      </div>

      {idx?.running && (
        <div className="notice"><Spinner size={16} /> Indexing the drive… {idx.count.toLocaleString()} items so far</div>
      )}
      {busy && !res && <div className="pad-y"><Spinner /></div>}
      {!q.trim() && !idx?.running && <Empty icon="search" title="Find anything" text="Type part of a movie, series, folder or photo name." />}
      {q.trim() && res && !res.results.length && !idx?.running && <Empty icon="search" title="No matches" text={`Nothing named like “${q}”.`} />}

      <div className="list">
        {res?.results.map((e) => (
          <button key={e.path} className="row" onClick={() => openItem(e)}>
            <Thumb src={e.kind === 'dir' ? media.cover(e.path) : (e.kind === 'video' || e.kind === 'image') ? media.thumb(e.path) : null}
              icon={KIND_ICON[e.kind]} className={`row-thumb k-${e.kind}`} />
            <div className="row-text">
              <div className="row-title">{e.name}</div>
              <div className="row-sub">{parentOf(e.path) || driveName()}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
