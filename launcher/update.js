// Bausteine für das Selbst-Update: Versionen vergleichen, Release suchen, laden, prüfen, entpacken.
// Keine Abhängigkeiten, kein Docker-Zugriff. Der Starter (launcher.js) nutzt diese Funktionen.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, normalize, isAbsolute } from 'node:path';

export const parseVer = v => { const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim()); return m ? m.slice(1).map(Number) : null; };
export function cmpVer(a, b) {
  const x = parseVer(a), y = parseVer(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
export const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const MAX = 20 * 1024 * 1024; // ein Release ist ca. 100 KB; alles über 20 MB ist sicher falsch
async function get(url, { json = false, timeoutMs = 60e3 } = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': 'SolarPilot-Updater', Accept: json ? 'application/vnd.github+json' : 'application/octet-stream' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} bei ${new URL(url).host}`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > MAX) throw new Error('Download zu groß');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX) throw new Error('Download zu groß');
  return json ? JSON.parse(buf.toString('utf8')) : buf;
}

// Neuestes freigegebenes Release (keine Vorabversionen, keine Entwürfe).
export async function latestRelease(api) {
  const r = await get(api, { json: true, timeoutMs: 30e3 });
  const version = String(r.tag_name || '').replace(/^v/, '');
  if (!parseVer(version)) throw new Error('Release ohne gültige Versionsnummer');
  const asset = n => (r.assets || []).find(a => a.name === n);
  const pkg = asset(`solarpilot-${version}.tar.gz`), sum = asset(`solarpilot-${version}.tar.gz.sha256`);
  return { version, notes: String(r.body || '').slice(0, 4000), date: r.published_at || null, pkgUrl: pkg?.browser_download_url || null, sumUrl: sum?.browser_download_url || null };
}

// Lädt Paket und Prüfsumme, vergleicht sie und entpackt in dir. Gibt die Versionsnummer aus package.json zurück.
export async function download(rel, dir) {
  if (!rel.pkgUrl || !rel.sumUrl) throw new Error('Release unvollständig (Paket oder Prüfsumme fehlt)');
  const [pkg, sumBuf] = [await get(rel.pkgUrl), await get(rel.sumUrl, { timeoutMs: 30e3 })];
  const want = sumBuf.toString('utf8').trim().split(/\s+/)[0].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) throw new Error('Prüfsummen-Datei ungültig');
  if (sha256(pkg) !== want) throw new Error('Prüfsumme stimmt nicht, Download verworfen');
  untar(gunzipSync(pkg, { maxOutputLength: 5 * MAX }), dir);
  return checkApp(dir);
}

// Prüft, ob in dir eine vollständige App liegt; gibt ihre Version zurück.
export function checkApp(dir) {
  for (const f of ['package.json', 'src/server.js', 'public/index.html']) if (!existsSync(join(dir, f))) throw new Error(`Paket unvollständig: ${f} fehlt`);
  const v = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
  if (!parseVer(v)) throw new Error('Paket ohne gültige Versionsnummer');
  return v;
}

// Minimaler Tar-Leser (ustar): nur normale Dateien und Ordner, keine Pfade nach außen.
export function untar(buf, dir) {
  mkdirSync(dir, { recursive: true });
  const str = (o, n) => buf.toString('utf8', o, o + n).replace(/\0.*$/s, '');
  let off = 0, files = 0;
  while (off + 512 <= buf.length) {
    if (buf.subarray(off, off + 512).every(b => b === 0)) break;
    const name = str(off, 100), size = parseInt(str(off + 124, 12).trim() || '0', 8), type = String.fromCharCode(buf[off + 156] || 48), prefix = str(off + 345, 155);
    const path = normalize((prefix ? prefix + '/' : '') + name).replace(/^\.\//, '');
    if (!Number.isFinite(size) || size < 0) throw new Error('Paket beschädigt');
    const data = off + 512;
    if (path && path !== '.' && path !== './') {
      if (isAbsolute(path) || path.split(/[\\/]/).includes('..')) throw new Error('Paket enthält ungültigen Pfad');
      const target = join(dir, path);
      if (type === '5') mkdirSync(target, { recursive: true });
      else if (type === '0') { mkdirSync(join(target, '..'), { recursive: true }); writeFileSync(target, buf.subarray(data, data + size)); files++; }
      else throw new Error(`Paket enthält nicht erlaubten Eintrag (${type}): ${path}`);
    }
    off = data + Math.ceil(size / 512) * 512;
  }
  if (!files) throw new Error('Paket leer');
  return files;
}
