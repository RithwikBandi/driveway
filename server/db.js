import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CACHE_DIR } from './config.js';

// Lives on the Mac (~/Library/Caches/driveway), never on the drive.
export const db = new DatabaseSync(path.join(CACHE_DIR, 'driveway.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS probe (key TEXT PRIMARY KEY, json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS progress (
    path TEXT PRIMARY KEY, position REAL NOT NULL, duration REAL NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER, mtime INTEGER
  );
  CREATE INDEX IF NOT EXISTS files_kind ON files(kind);
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
`);

export const getMeta = (k) => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? null;
export const setMeta = (k, v) => db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, String(v));
