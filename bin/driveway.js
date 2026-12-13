#!/usr/bin/env node
import os from 'node:os';
import { spawn } from 'node:child_process';
import qrcode from 'qrcode-terminal';
import fs from 'node:fs';
import path from 'node:path';
import { PORT, ROOT, loadConfig, saveConfig, externalDrives } from '../server/config.js';
import { killChildren } from '../server/media.js';

const [cmd, arg] = process.argv.slice(2);

if (cmd === 'pin') {
  if (!/^\d{4,8}$/.test(arg || '')) { console.log('Usage: npm run pin -- 123456   (4 to 8 digits)'); process.exit(1); }
  const c = loadConfig(); c.pin = arg; saveConfig(c);
  console.log(`PIN changed to ${arg}. Devices will need to log in again.`);
  process.exit(0);
}

if (cmd === 'drive') {
  const target = arg ? path.resolve(arg) : '';
  let ok = false;
  try { ok = !!target && fs.statSync(target).isDirectory() && fs.realpathSync(target) !== '/'; } catch { /* missing */ }
  if (!ok) {
    console.log('Usage: npm run drive -- "/Volumes/Your Drive"\n\nDrives plugged in now:');
    for (const d of externalDrives()) console.log(`  ${d}`);
    process.exit(1);
  }
  const c = loadConfig(); c.root = target; saveConfig(c);
  console.log(`Driveway will serve ${target} (read-only).`);
  process.exit(0);
}

if (!ROOT) {
  const drives = externalDrives();
  console.log('\n  Which drive should Driveway serve?\n');
  if (drives.length) for (const d of drives) console.log(`    npm run drive -- "${d}"`);
  else console.log('    Plug in a drive, then run:  npm run drive -- "/Volumes/Your Drive"');
  console.log('\n  (Run one of these once; Driveway remembers it.)\n');
  process.exit(1);
}

function lanAddress() {
  for (const name of ['en0', 'en1', ...Object.keys(os.networkInterfaces())]) {
    for (const a of os.networkInterfaces()[name] || []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

const { createServer } = await import('../server/index.js');
const { app, config } = await createServer();
await app.listen({ host: '0.0.0.0', port: PORT });

// Keep the Mac awake (not the display) while the server runs.
const caf = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: true });
caf.unref();

const ip = lanAddress();
const url = ip ? `http://${ip}:${PORT}` : `http://localhost:${PORT}`;
console.log('\n  Driveway is running (read-only)\n');
console.log(`  Drive:   ${ROOT}     (change: npm run drive -- "/Volumes/Other")`);
console.log(`  Open:    ${url}`);
console.log(`  Also:    http://${os.hostname().replace(/\.local$/, '')}.local:${PORT}`);
console.log(`  PIN:     ${config.pin}     (change: npm run pin -- 123456)\n`);
console.log('  Scan with your phone camera (same Wi-Fi):\n');
qrcode.generate(url, { small: true });
console.log('\n  Press Ctrl+C to stop.\n');

// Stop every ffmpeg first (a long subtitle read would otherwise keep running), then exit.
const shutdown = async () => {
  killChildren();
  setTimeout(() => process.exit(0), 1500).unref();
  await app.close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
