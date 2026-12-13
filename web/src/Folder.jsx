import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { listFolder, listCache, useLocal, goTo, href, collatorCompare, parentOf } from './lib.js';
import { TopBar, Card, Crumbs, Spinner, Empty } from './ui.jsx';
import { Icon } from './icons.jsx';

const SORTS = { name: 'Name', date: 'Newest', size: 'Largest' };

export default function Folder({ path }) {
  const [data, setData] = useState(listCache.get(path) || null);
  const [err, setErr] = useState('');
  const [view, setView] = useLocal('rm.view', 'grid');
  const [sort, setSort] = useLocal('rm.sort', 'name');
  const [showOther, setShowOther] = useLocal('rm.other', false);

  useEffect(() => {
    let on = true;
    listFolder(path).then((d) => on && setData(d)).catch((e) => on && setErr(e.message));
    return () => { on = false; };
  }, [path]);

  const goUp = useCallback(() => goTo(href.folder(parentOf(path))), [path]);
  // The Folders button returns here later ("where I was browsing").
  useEffect(() => { try { localStorage.setItem('rm.lastFolder', path); } catch { /* private mode */ } }, [path]);

  // Remember and restore scroll position per folder.
  const scrollKey = `rm.scroll:${path}`;
  useLayoutEffect(() => {
    if (!data) return;
    const y = Number(sessionStorage.getItem(scrollKey) || 0);
    window.scrollTo(0, y);
  }, [!!data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let t;
    const onScroll = () => { clearTimeout(t); t = setTimeout(() => sessionStorage.setItem(scrollKey, String(window.scrollY)), 120); };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [scrollKey]);

  const { items, photoMode, hidden, counts } = useMemo(() => {
    const all = data?.entries || [];
    const visible = all.filter((e) => showOther || (e.kind !== 'other' && e.kind !== 'sub'));
    const sorted = [...visible].sort((a, b) => {
      if ((a.kind === 'dir') !== (b.kind === 'dir')) return a.kind === 'dir' ? -1 : 1;
      if (sort === 'date') return b.mtime - a.mtime;
      if (sort === 'size') return b.size - a.size;
      return collatorCompare(a.name, b.name);
    });
    const files = all.filter((e) => e.kind !== 'dir');
    const imgs = files.filter((e) => e.kind === 'image').length;
    const c = { dir: 0, video: 0, image: 0 };
    all.forEach((e) => { if (c[e.kind] !== undefined) c[e.kind]++; });
    return { items: sorted, photoMode: files.length > 8 && imgs / files.length > 0.6, hidden: all.length - visible.length, counts: c };
  }, [data, sort, showOther]);

  const layout = view === 'list' ? 'list' : photoMode ? 'photo' : 'grid';
  const dirs = items.filter((e) => e.kind === 'dir');
  const files = items.filter((e) => e.kind !== 'dir');
  const summary = [
    counts.dir && `${counts.dir} folder${counts.dir > 1 ? 's' : ''}`,
    counts.video && `${counts.video} video${counts.video > 1 ? 's' : ''}`,
    counts.image && `${counts.image} photo${counts.image > 1 ? 's' : ''}`,
  ].filter(Boolean).join(' · ');

  return (
    <div className="page">
      <TopBar title={data?.name || path.split('/').pop()} sub={summary}
        backLabel={parentOf(path) ? parentOf(path).split('/').pop() : 'Home'} onBack={goUp} />
      <Crumbs path={path} />

      <div className="toolbar">
        <div className="seg">
          <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} aria-label="Grid view"><Icon name="grid" size={17} /></button>
          <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label="List view"><Icon name="list" size={17} /></button>
        </div>
        <label className="select">
          <Icon name="sort" size={16} />
          <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
            {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        {(hidden > 0 || showOther) && (
          <button className={`chip ${showOther ? 'on' : ''}`} onClick={() => setShowOther(!showOther)}>
            {showOther ? 'Hide other files' : `+${hidden} other files`}
          </button>
        )}
      </div>

      {err && <Empty icon="folder" title="Couldn't open this folder" text={err} />}
      {!data && !err && <div className="pad-y"><Spinner /></div>}
      {data && !items.length && <Empty icon="folder" title="Nothing to show here" text={hidden ? 'This folder only has other file types.' : 'This folder is empty.'} />}

      {dirs.length > 0 && (
        <div className={layout === 'list' ? 'list' : 'grid grid-folders'}>
          {dirs.map((e) => <Card key={e.path} e={e} layout={layout === 'list' ? 'list' : 'grid'} />)}
        </div>
      )}
      {files.length > 0 && (
        <div className={layout === 'list' ? 'list' : layout === 'photo' ? 'photo-grid' : 'grid'} style={dirs.length ? { marginTop: 18 } : undefined}>
          {files.map((e) => <Card key={e.path} e={e} layout={layout} />)}
        </div>
      )}
    </div>
  );
}
