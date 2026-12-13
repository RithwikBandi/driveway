import { msSinceUse } from './activity.js';
import { subtitleBusy } from './media.js';
import path from 'node:path';
import { db, getMeta, setMeta } from './db.js';
import { rootReal, isDevClutter } from './files.js';
import { thumbnail, thumbBusy } from './thumbs.js';
import { sessionStats } from './hls.js';
import { indexState } from './indexer.js';

/*
 * Idle preview preparation. When nobody is browsing or watching, make the
 * grid previews for every photo and video ahead of time (one file at a time),
 * so folders open instantly later. Only READS the drive; previews are written
 * to the Mac's cache folder. Pauses the moment a person uses the app.
 */
export const THUMB_W = 400; // the one preview size the app asks for
export const warmState = { done: 0, total: 0, running: false, finished: getMeta('warm_done') === '1' };

export { noteUse } from './activity.js';

const idle = () =>
  msSinceUse() > 8000 && !subtitleBusy() && !thumbBusy() && sessionStats().length === 0 && !indexState.running;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function warmLoop() {
  if (warmState.running) return;
  warmState.running = true;
  try {
    const rows = db.prepare("SELECT path, kind FROM files WHERE kind IN ('image', 'video') ORDER BY path").all()
      .filter((r) => !r.path.split('/').some(isDevClutter));
    warmState.total = rows.length;
    warmState.done = 0;
    const root = await rootReal();
    for (const r of rows) {
      while (!idle()) await sleep(2000);
      try { await thumbnail(path.join(root, r.path), r.kind, THUMB_W); } catch { /* unreadable file: skip */ }
      warmState.done++;
      await sleep(40); // stay gentle on the spinning drive
    }
    warmState.finished = true;
    setMeta('warm_done', '1');
  } catch { /* drive unplugged: try again later */ }
  finally { warmState.running = false; }
}
