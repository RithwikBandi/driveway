import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

// The drive is only ever READ. Everything the app writes (thumbnails, converted
// video, settings, database) lives on the Mac, never on the drive.
export const PORT = Number(process.env.PORT || 8765);
// DRIVEWAY_CACHE / DRIVEWAY_CONFIG let a second copy (e.g. the demo library) keep its own state.
export const CACHE_DIR = path.resolve(process.env.DRIVEWAY_CACHE || path.join(os.homedir(), 'Library', 'Caches', 'driveway'));
export const CONFIG_DIR = path.resolve(process.env.DRIVEWAY_CONFIG || path.join(os.homedir(), '.config', 'driveway'));
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

/** External drives currently plugged in (everything in /Volumes except the Mac's own disk). */
export function externalDrives() {
  // Hidden system volumes (Recovery, Preboot...) are mounted "nobrowse"; Finder doesn't show them, nor do we.
  let hidden = new Set();
  try {
    const out = execFileSync('/sbin/mount', { encoding: 'utf8' });
    hidden = new Set(out.split('\n').filter((l) => /\bnobrowse\b/.test(l)).map((l) => (l.match(/ on (.+) \(/) || [])[1]).filter(Boolean));
  } catch { /* not macOS: fall back to the plain list */ }
  let names = [];
  try { names = fs.readdirSync('/Volumes'); } catch { return []; }
  return names
    .filter((n) => !n.startsWith('.'))
    .map((n) => path.join('/Volumes', n))
    .filter((p) => !hidden.has(p))
    .filter((p) => { try { return fs.realpathSync(p) !== '/' && fs.statSync(p).isDirectory(); } catch { return false; } });
}

/** Which drive to serve: DRIVEWAY_ROOT, else the one saved with `npm run drive`, else the only external drive. */
function pickRoot() {
  if (process.env.DRIVEWAY_ROOT) return process.env.DRIVEWAY_ROOT;
  try { const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); if (c.root) return c.root; } catch { /* first run */ }
  const drives = externalDrives();
  return drives.length === 1 ? drives[0] : '';
}
export const ROOT = pickRoot() ? path.resolve(pickRoot()) : '';
export const DRIVE_NAME = ROOT ? path.basename(ROOT) : '';

if (ROOT && (CACHE_DIR.startsWith(ROOT + path.sep) || CONFIG_DIR.startsWith(ROOT + path.sep) || ROOT === '/')) {
  throw new Error('Refusing to start: pick an external drive, and keep cache/config off it.');
}

for (const d of ['thumbs', 'hls', 'subs', 'images']) {
  fs.mkdirSync(path.join(CACHE_DIR, d), { recursive: true });
}
fs.mkdirSync(CONFIG_DIR, { recursive: true });

export function loadConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* first run */ }
  let changed = false;
  if (!c.pin) { c.pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); changed = true; }
  if (!c.secret) { c.secret = crypto.randomBytes(32).toString('hex'); changed = true; }
  if (changed) saveConfig(c);
  return c;
}

export function saveConfig(c) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
}

// Cache size limits (bytes) for the Mac's internal disk.
export const LIMITS = {
  thumbs: 2 * 1024 ** 3,
  images: 2 * 1024 ** 3,
  subs: 200 * 1024 ** 2,
};
