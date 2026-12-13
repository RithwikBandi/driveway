import { useEffect, useState } from 'react';
import { api, listFolder, listCache, media, nav, href, fmtTime, prettyName, showName } from './lib.js';
import { TopBar, Card, Thumb, Spinner, Empty } from './ui.jsx';
import { Icon } from './icons.jsx';

export default function Home() {
  const [root, setRoot] = useState(listCache.get('') || null);
  const [cont, setCont] = useState([]);
  const [err, setErr] = useState('');
  const [prep, setPrep] = useState(null);
  useEffect(() => { api.prep().then(setPrep).catch(() => {}); }, []);

  useEffect(() => {
    listFolder('').then(setRoot).catch((e) => setErr(e.message));
    api.continue().then(setCont).catch(() => {});
  }, []);

  const dirs = root?.entries.filter((e) => e.kind === 'dir') || [];
  const files = root?.entries.filter((e) => e.kind !== 'dir' && e.kind !== 'other' && e.kind !== 'sub') || [];

  return (
    <div className="page">
      <TopBar title="Driveway" sub="Your drive, on every screen" />

      <button className="search-pill" onClick={() => nav(href.search())}>
        <Icon name="search" size={18} /> <span>Search movies, series, photos…</span>
      </button>

      {cont.length > 0 && (
        <section>
          <h2 className="section-title">Continue watching</h2>
          <div className="rail">
            {cont.map((c) => (
              <button key={c.path} className="rail-card" onClick={() => nav(href.video(c.path))}>
                <div className="card-media">
                  <Thumb src={media.frame(c.path, c.position)} icon="film" className="r16x9" />
                  <span className="rail-play"><Icon name="play" size={18} /></span>
                  <div className="bar on-thumb"><span style={{ width: `${c.progress * 100}%` }} /></div>
                </div>
                <div className="card-title">{prettyName(c.name)}</div>
                <div className="card-sub">{[showName(c.path), `${fmtTime(c.duration - c.position)} left`].filter(Boolean).join(' · ')}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="section-title">Library</h2>
        {err && <Empty icon="drive" title="Couldn't open the drive" text={err} />}
        {!root && !err && <div className="pad-y"><Spinner /></div>}
        <div className="grid grid-folders">
          {dirs.map((e) => <Card key={e.path} e={e} layout="grid" />)}
        </div>
      </section>

      {files.length > 0 && (
        <section>
          <h2 className="section-title">Files</h2>
          <div className="grid">
            {files.map((e) => <Card key={e.path} e={e} layout="grid" />)}
          </div>
        </section>
      )}
      <footer className="foot"><Icon name="lock" size={14} /> Read-only · nothing on the drive can be changed from here</footer>
      {prep?.running && prep.total > 0 && !prep.finished && (
        <div className="foot prep">Preparing previews in the background · {Math.floor((prep.done / prep.total) * 100)}% (pauses while you watch)</div>
      )}
    </div>
  );
}
