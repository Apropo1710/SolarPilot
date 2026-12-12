// SolarPilot-Starter: startet die App als Kindprozess, holt freigegebene Updates von GitHub
// und kehrt von selbst zur Vorversion zurück, wenn eine neue Version nicht startet.
// Ablage: APP_DIR/<version>/ (geladene Versionen), APP_DIR/state.json (Zustand). Die Version im Image ist der letzte Rückfall.
import { fork } from 'node:child_process';
import { readFileSync, writeFileSync, renameSync, rmSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cmpVer, parseVer, latestRelease, download, checkApp } from './update.js';

const env = process.env;
const HERE = dirname(fileURLToPath(import.meta.url));
const BUILTIN = env.SP_BUILTIN_DIR || join(HERE, '..');
const APP_DIR = env.SP_APP_DIR || join(env.DATA_DIR || './data', 'app');
const API = env.SP_RELEASE_API || 'https://api.github.com/repos/Apropo1710/SolarPilot/releases/latest';
const PORT = Number(env.PORT || 8080);
const READY_MS = Number(env.SP_READY_MS || 120e3);
const CHECK_EVERY = Number(env.SP_CHECK_EVERY_MS || 6 * 3600e3), FIRST_CHECK = Number(env.SP_FIRST_CHECK_MS || 3 * 60e3);
const CHILD_ARGS = ['--max-old-space-size=' + (env.SP_HEAP_MB || 384), '--disable-warning=ExperimentalWarning'];
const log = (...a) => console.log('[Starter]', ...a);

mkdirSync(APP_DIR, { recursive: true });
const STATE = join(APP_DIR, 'state.json');
let state = { auto: true, current: null, previous: null, bad: [], lastCheck: null, latest: null, lastError: null, lastUpdate: null };
try { state = { ...state, ...JSON.parse(readFileSync(STATE, 'utf8')) }; } catch { /* erster Start */ }
const save = () => { const t = STATE + '.tmp'; writeFileSync(t, JSON.stringify(state, null, 1)); renameSync(t, STATE); };
const builtinVer = checkApp(BUILTIN);
const dirOf = v => v === 'builtin' ? BUILTIN : join(APP_DIR, v);
const usable = v => v && parseVer(v) && !state.bad.includes(v) && existsSync(join(APP_DIR, v, 'src', 'server.js'));

// Reihenfolge: aktuelle Version, Vorversion, Version im Image. Ist das Image neuer (von Hand getauscht), gewinnt das Image.
function candidates() {
  const list = [];
  for (const v of [state.current, state.previous]) if (usable(v) && cmpVer(v, builtinVer) > 0 && !list.includes(v)) list.push(v);
  list.push('builtin');
  return list;
}
const verOf = c => c === 'builtin' ? builtinVer : c;

let child = null, running = null, healthy = false, crashes = [], stopping = false, busy = null, readyTimer = null;

function start(c) {
  running = c; healthy = false;
  log(`starte Version ${verOf(c)}${c === 'builtin' ? ' (aus dem Image)' : ''}`);
  const ch = fork(join(dirOf(c), 'src', 'server.js'), [], { execArgv: CHILD_ARGS, env: { ...env, SP_VERSION: verOf(c), SP_LAUNCHER: '1' }, stdio: 'inherit' });
  child = ch;
  readyTimer = setTimeout(() => { log(`Version ${verOf(c)} meldet sich nicht`); ch.kill('SIGKILL'); }, READY_MS);
  ch.on('message', m => onMessage(ch, m));
  ch.on('exit', (code, sig) => onExit(ch, c, code, sig));
}

async function onMessage(ch, m) {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'ready' && ch === child) {
    clearTimeout(readyTimer);
    // Gegenprobe: antwortet der Server wirklich?
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/me`, { signal: AbortSignal.timeout(10e3) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      healthy = true; log(`Version ${verOf(running)} läuft`);
      if (busy === 'restart') busy = null;
    } catch (e) { log('Gegenprobe fehlgeschlagen:', e.message); ch.kill('SIGKILL'); }
  }
  if (m.type === 'update' && ch.connected) {
    let reply;
    try { reply = { ok: true, data: await handle(m) }; } catch (e) { reply = { ok: false, error: e.message }; }
    if (ch.connected) ch.send({ type: 'update-reply', id: m.id, ...reply });
  }
}

function onExit(ch, c, code, sig) {
  clearTimeout(readyTimer);
  if (ch !== child) return;
  child = null;
  if (stopping) return;
  log(`Version ${verOf(c)} beendet (Code ${code ?? sig})`);
  const now = Date.now();
  crashes = crashes.filter(t => now - t < 10 * 60e3); crashes.push(now);
  // Nie sauber gestartet oder dreimal in 10 Minuten abgestürzt: diese Version gilt als defekt, Rückfall.
  if ((!healthy || crashes.length >= 3) && c !== 'builtin') {
    if (!state.bad.includes(c)) state.bad.push(c);
    const next = candidates()[0];
    state.lastError = `Version ${c} ist nicht sauber gestartet. Zurück auf Version ${verOf(next)}.`;
    if (state.current === c) { state.current = state.previous !== c ? state.previous : null; state.previous = null; }
    save(); log(state.lastError);
    crashes = []; busy = null;
    return start(next);
  }
  setTimeout(() => { if (!child && !stopping) start(candidates()[0]); }, c === 'builtin' && !healthy ? 30e3 : 5e3);
}

function stopChild() {
  return new Promise(ok => {
    const ch = child; if (!ch) return ok();
    child = null;
    const t = setTimeout(() => ch.kill('SIGKILL'), 15e3);
    ch.once('exit', () => { clearTimeout(t); ok(); });
    ch.kill('SIGTERM');
  });
}

function status() {
  const run = verOf(running);
  return {
    enabled: true, running: run, builtin: builtinVer, auto: state.auto, lastCheck: state.lastCheck,
    latest: state.latest && { version: state.latest.version, notes: state.latest.notes, date: state.latest.date },
    updateAvailable: !!(state.latest && cmpVer(state.latest.version, run) > 0 && !state.bad.includes(state.latest.version)),
    previous: state.current === running ? state.previous : null, busy, lastError: state.lastError, lastUpdate: state.lastUpdate, bad: state.bad,
  };
}

async function check() {
  try { state.latest = await latestRelease(API); state.lastCheck = new Date().toISOString(); }
  catch (e) { state.lastCheck = new Date().toISOString(); state.lastError = 'Suche nach Updates fehlgeschlagen: ' + e.message; save(); throw e; }
  save(); return state.latest;
}

async function install() {
  if (busy) throw new Error('Update läuft schon');
  busy = 'download';
  try {
    const rel = await check();
    const run = verOf(running);
    if (cmpVer(rel.version, run) <= 0) { busy = null; return { installed: false, message: `Version ${run} ist aktuell.` }; }
    if (state.bad.includes(rel.version)) { busy = null; return { installed: false, message: `Version ${rel.version} ist früher nicht gestartet und wird übersprungen.` }; }
    const tmp = join(APP_DIR, '.neu');
    rmSync(tmp, { recursive: true, force: true });
    const v = await download(rel, tmp);
    if (v !== rel.version) throw new Error(`Paket hat Version ${v} statt ${rel.version}`);
    rmSync(join(APP_DIR, v), { recursive: true, force: true });
    renameSync(tmp, join(APP_DIR, v));
    state.previous = running === 'builtin' ? null : running;
    state.current = v; state.lastError = null; state.lastUpdate = { from: run, to: v, at: new Date().toISOString() };
    save(); cleanup();
    log(`Update ${run} → ${v}, starte neu`);
    busy = 'restart';
    setTimeout(async () => { await stopChild(); crashes = []; start(candidates()[0]); }, 500);
    return { installed: true, message: `Version ${v} wird gestartet.` };
  } catch (e) {
    busy = null; state.lastError = 'Update fehlgeschlagen: ' + e.message; save(); throw e;
  }
}

// Nur aktuelle und Vorversion behalten.
function cleanup() {
  for (const d of readdirSync(APP_DIR)) if (parseVer(d) && d !== state.current && d !== state.previous) rmSync(join(APP_DIR, d), { recursive: true, force: true });
}

async function handle(m) {
  if (m.action === 'status') return status();
  if (m.action === 'check') { await check(); return status(); }
  if (m.action === 'install') return { ...(await install()), ...status() };
  if (m.action === 'auto') { state.auto = !!m.auto; save(); return status(); }
  throw new Error('unbekannte Aktion');
}

async function autoRun() {
  if (!state.auto || busy || !healthy) return;
  try { await install(); } catch (e) { log(e.message); }
}
setTimeout(autoRun, FIRST_CHECK).unref();
setInterval(autoRun, CHECK_EVERY).unref();

for (const s of ['SIGTERM', 'SIGINT']) process.on(s, async () => { stopping = true; log('stoppe'); await stopChild(); process.exit(0); });
if (state.current && !usable(state.current) && state.current !== null) log(`Version ${state.current} fehlt oder ist defekt, nehme Rückfall`);
start(candidates()[0]);
