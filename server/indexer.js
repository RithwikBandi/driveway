import fs from 'node:fs/promises';
import path from 'node:path';
import { db, getMeta, setMeta } from './db.js';
import { rootReal, isHidden, isDevClutter, kindOf } from './files.js';
import { msSinceUse } from './activity.js';
import { subtitleBusy } from './media.js';

/*
 * Background search index: walks the drive one folder at a time (read-only
 * directory listings) and stores names in SQLite on the Mac.
 */
export const indexState = { running: false, count: 0, finishedAt: Number(getMeta('indexed_at')) || 0, error: '' };

const yieldNow = () => new Promise((r) => setImmediate(r));

export async function buildIndex() {
  if (indexState.running) return;
  indexState.running = true;
  indexState.count = 0;
  indexState.error = '';
  try {
    const root = await rootReal();
    db.exec('DROP TABLE IF EXISTS files_new; CREATE TABLE files_new (path TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER, mtime INTEGER);');
    const insert = db.prepare('INSERT OR REPLACE INTO files_new (path, name, kind, size, mtime) VALUES (?, ?, ?, ?, ?)');
    const stack = [''];
    while (stack.length) {
      const rel = stack.pop();
      let dirents;
      try { dirents = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
      db.exec('BEGIN');
      for (const d of dirents) {
        if (isHidden(d.name)) continue;
        const p = rel ? `${rel}/${d.name}` : d.name;
        const isDir = d.isDirectory();
        if (isDir && (d.name.toLowerCase().endsWith('.app') || isDevClutter(d.name))) continue;
        if (isDir) stack.push(p);
        insert.run(p, d.name, kindOf(d.name, isDir), 0, 0);
        indexState.count++;
      }
      db.exec('COMMIT');
      // Someone is browsing or watching: go gently, so the drive answers them first.
      // While subtitles are being read for someone watching, wait: that read comes first.
      while (subtitleBusy()) await new Promise((r) => setTimeout(r, 1000));
      if (msSinceUse() < 8000) await new Promise((r) => setTimeout(r, 300));
      else await yieldNow();
    }
    db.exec('BEGIN; DROP TABLE files; ALTER TABLE files_new RENAME TO files; CREATE INDEX IF NOT EXISTS files_kind ON files(kind); COMMIT;');
    indexState.finishedAt = Date.now();
    setMeta('indexed_at', indexState.finishedAt);
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* not in tx */ }
    indexState.error = e.message;
  } finally {
    indexState.running = false;
  }
}

export function search(q, limit = 200) {
  const words = String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
  if (!words.length) return [];
  const esc = (w) => w.replace(/[\\%_]/g, (c) => `\\${c}`);
  const where = words.map(() => "name LIKE ? ESCAPE '\\'").join(' AND ');
  const args = words.map((w) => `%${esc(w)}%`);
  const q1 = (table) => db.prepare(
    `SELECT path, name, kind FROM ${table} WHERE ${where} AND kind IN ('dir','video','image','audio')
     ORDER BY (kind = 'dir') DESC, length(name) ASC LIMIT ?`,
  ).all(...args, limit);
  const out = q1('files');
  // While a fresh index is being built, also search what it has found so far.
  if (indexState.running && out.length < limit) {
    try {
      const seen = new Set(out.map((r) => r.path));
      for (const r of q1('files_new')) if (!seen.has(r.path) && out.length < limit) out.push(r);
    } catch { /* not created yet */ }
  }
  return out;
}
