// Starter mit Selbst-Update: Fake-Apps und ein Fake-GitHub lokal, kein Netz nötig.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { cmpVer, untar, sha256 } from '../launcher/update.js';

const LAUNCHER = fileURLToPath(new URL('../launcher/launcher.js', import.meta.url));
const APP = v => ({
  'package.json': JSON.stringify({ version: v, type: 'module' }),
  'public/index.html': 'x',
  'src/server.js': `import http from 'node:http';
const s = http.createServer((q, r) => {
  if (q.url === '/api/me') return r.end(JSON.stringify({ version: '${v}' }));
  if (q.url.startsWith('/api/do/')) { process.send({ type: 'update', id: 7, action: q.url.slice(8) }); process.once('message', m => r.end(JSON.stringify(m))); return; }
  r.end('x');
});
s.listen(process.env.PORT, () => process.send?.({ type: 'ready' }));
process.on('disconnect', () => process.exit(0));`,
});
const BROKEN = v => ({ ...APP(v), 'src/server.js': 'process.exit(1);' });

// Kleiner ustar-Schreiber (wie `tar --format=ustar` in der CI).
function tar(files) {
  const parts = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), h = Buffer.alloc(512);
    h.write(name, 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136); h.write('        ', 148); h.write('0', 156); h.write('ustar\0' + '00', 257);
    let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(h, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

test('Versionen vergleichen', () => {
  assert.ok(cmpVer('0.10.0', '0.9.9') > 0); assert.equal(cmpVer('v1.2.3', '1.2.3'), 0); assert.ok(cmpVer('0.5.0', 'quatsch') > 0);
});
test('Tar: Dateien entpacken, Pfade nach außen ablehnen', () => {
  const d = mkdtempSync(join(tmpdir(), 'sp-t-'));
  assert.equal(untar(tar({ 'a/b.txt': 'hallo' }), d), 1);
  assert.equal(readFileSync(join(d, 'a/b.txt'), 'utf8'), 'hallo');
  assert.throws(() => untar(tar({ '../boese.txt': 'x' }), d), /ungültigen Pfad/);
  assert.throws(() => untar(tar({ '/etc/boese': 'x' }), d), /ungültigen Pfad/);
});

test('Update, Prüfsumme, Rückfall bei defekter Version', { timeout: 60e3 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'sp-l-')), builtin = join(root, 'image'), data = join(root, 'data');
  for (const [f, c] of Object.entries(APP('0.5.0'))) { mkdirSync(join(builtin, f, '..'), { recursive: true }); writeFileSync(join(builtin, f), c); }
  // Fake-GitHub: liefert, was in rel steht.
  let rel = null;
  const gh = createServer((q, r) => {
    if (q.url === '/latest') return rel ? r.end(JSON.stringify({ tag_name: 'v' + rel.v, body: 'Neu: ' + rel.v, published_at: '2026-12-12T12:00:00Z', assets: [{ name: `solarpilot-${rel.v}.tar.gz`, browser_download_url: `${base}/pkg` }, { name: `solarpilot-${rel.v}.tar.gz.sha256`, browser_download_url: `${base}/sum` }] })) : (r.statusCode = 404, r.end());
    if (q.url === '/pkg') return r.end(rel.pkg);
    if (q.url === '/sum') return r.end(rel.sum + '  datei\n');
  });
  await new Promise(ok => gh.listen(0, ok));
  const base = `http://127.0.0.1:${gh.address().port}`;
  const publish = (v, files, badSum = false) => { const pkg = gzipSync(tar(files)); rel = { v, pkg, sum: badSum ? 'a'.repeat(64) : sha256(pkg) }; };
  const port = await new Promise(ok => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const L = spawn(process.execPath, [LAUNCHER], { env: { ...process.env, PORT: String(port), SP_BUILTIN_DIR: builtin, SP_APP_DIR: join(data, 'app'), SP_RELEASE_API: base + '/latest', SP_FIRST_CHECK_MS: '600000', SP_READY_MS: '5000' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; L.stdout.on('data', d => out += d); L.stderr.on('data', d => out += d);
  const me = () => fetch(`http://127.0.0.1:${port}/api/me`).then(r => r.json()).catch(() => null);
  const act = a => fetch(`http://127.0.0.1:${port}/api/do/${a}`).then(r => r.json());
  const until = async (fn, ms = 15e3) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise(ok => setTimeout(ok, 200)); } throw new Error('Zeit abgelaufen\n' + out); };
  try {
    await until(async () => (await me())?.version === '0.5.0');
    // Kein Release vorhanden: Fehler wird gemeldet, App läuft weiter.
    const none = await act('install'); assert.equal(none.ok, false);
    // Falsche Prüfsumme: nichts wird installiert.
    publish('0.6.0', APP('0.6.0'), true);
    const bad = await act('install'); assert.equal(bad.ok, false); assert.match(bad.error, /Prüfsumme/);
    assert.equal((await me()).version, '0.5.0');
    // Richtiges Update.
    publish('0.6.0', APP('0.6.0'));
    const st = await act('status'); assert.equal(st.data.running, '0.5.0');
    const ok = await act('install'); assert.equal(ok.data.installed, true);
    await until(async () => (await me())?.version === '0.6.0');
    assert.ok(existsSync(join(data, 'app', '0.6.0', 'src', 'server.js')));
    // Schon aktuell.
    assert.equal((await act('install')).data.installed, false);
    // Defekte Version: Starter geht von selbst auf 0.6.0 zurück und merkt sich 0.7.0 als defekt.
    publish('0.7.0', BROKEN('0.7.0'));
    assert.equal((await act('install')).data.installed, true);
    await until(async () => { const s = JSON.parse(readFileSync(join(data, 'app', 'state.json'), 'utf8')); return s.bad.includes('0.7.0') && (await me())?.version === '0.6.0'; });
    const s2 = (await act('status')).data;
    assert.equal(s2.running, '0.6.0'); assert.equal(s2.updateAvailable, false); assert.match(s2.lastError, /0\.7\.0/);
    // Schalter speichern.
    assert.equal((await act('auto')).data.auto, false);
  } finally { L.kill('SIGTERM'); gh.close(); await new Promise(ok => L.once('exit', ok)); }
});
