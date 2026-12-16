import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb, getPrices, setPrices, getConsumers, setConsumers, getSetting, setSetting } from './db.js';
import { hashPassword, verifyHash, makeSession, verifySession, newSecret, makeLimiter } from './auth.js';
import * as influx from './influx.js';
import { rangeFor, localDate, makeBuilder, rollupMonths, dayStart, HISTORY_FROM } from './calc.js';
import { createStore } from './store.js';
import { createBridge } from './iobroker.js';
import { createForecast } from './forecast.js';
import { createOwnForecast } from './ownfc.js';

const PUB = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const VERSION = process.env.SP_VERSION || JSON.parse(await readFile(join(PUB, '..', 'package.json'), 'utf8')).version;

// Verbindung zum Starter (launcher/launcher.js): nur vorhanden, wenn die App von ihm gestartet wurde.
function launcherLink() {
  if (!process.send || process.env.SP_LAUNCHER !== '1') return null;
  let n = 0; const wait = new Map();
  process.on('message', m => { if (m?.type === 'update-reply' && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.ok ? w.ok(m.data) : w.no(new Error(m.error)); } });
  return (action, extra = {}) => new Promise((ok, no) => {
    const id = ++n, t = setTimeout(() => { wait.delete(id); no(new Error('Starter antwortet nicht')); }, 120e3);
    wait.set(id, { ok: v => { clearTimeout(t); ok(v); }, no: e => { clearTimeout(t); no(e); } });
    process.send({ type: 'update', id, action, ...extra });
  });
}

export function createApp(cfg, { fetchHours = influx.hourly, fetchLast = influx.last, fetchSchema = influx.schema, updater = launcherLink(), fcFetch = fetch, ownOpts = {} } = {}) {
  const db = openDb(cfg.dataDir);
  let secret = cfg.sessionSecret || getSetting(db, 'session_secret');
  if (!secret) { secret = newSecret(); setSetting(db, 'session_secret', secret); }
  // Einspeisevergütung ist ein einzelner Wert (Einstellung); alter Wert aus dem neuesten Preis-Zeitraum wird übernommen.
  if (getSetting(db, 'feed_ct') == null) { const last = getPrices(db).at(-1); if (last) setSetting(db, 'feed_ct', String(last.feed_ct)); }
  const settings = () => ({ feed_ct: Number(getSetting(db, 'feed_ct') ?? 0), invest_eur: getSetting(db, 'invest_eur') == null || getSetting(db, 'invest_eur') === '' ? null : Number(getSetting(db, 'invest_eur')) });
  const limiter = makeLimiter();
  const cache = new Map(), inflight = new Map();
  const ic = cfg.influx;
  // Zugangsdaten: Datenbank ist maßgeblich. Gesetzte Umgebungsvariablen (alte Installation) werden einmalig übernommen,
  // damit beim Update nichts neu eingetragen werden muss. ADMIN_PASSWORD_RESET setzt das Passwort neu (Notfall, danach entfernen).
  if (cfg.adminPasswordReset) setSetting(db, 'admin_hash', hashPassword(cfg.adminPasswordReset));
  else if (!getSetting(db, 'admin_hash') && cfg.adminPassword) setSetting(db, 'admin_hash', hashPassword(cfg.adminPassword));
  for (const [k, v] of Object.entries(cfg.envInflux || {})) if (getSetting(db, 'influx_' + k) == null) setSetting(db, 'influx_' + k, v);
  const defaults = { url: ic.url, org: ic.org, bucket: ic.bucket, token: ic.token };
  const applyConn = () => { for (const k of Object.keys(defaults)) ic[k] = getSetting(db, 'influx_' + k) || defaults[k]; ic.orgId = ''; ic._tried = 0; };
  applyConn();
  const hasPassword = () => !!getSetting(db, 'admin_hash');
  const cookieFor = () => `sp_session=${makeSession(secret)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 86400}${cfg.secureCookie ? '; Secure' : ''}`;
  const connInfo = () => ({ url: ic.url, org: ic.org, bucket: ic.bucket, tokenSet: !!ic.token });
  // Prüft und speichert die Verbindungsangaben; leerer Token = bisherigen behalten.
  function saveConn(b) {
    const url = String(b.url ?? '').trim().replace(/\/$/, ''), org = String(b.org ?? '').trim(), bucket = String(b.bucket ?? '').trim(), token = String(b.token ?? '').trim();
    if (!/^https?:\/\/[^\s/]+/.test(url)) return 'Adresse muss mit http:// oder https:// beginnen';
    if (!org || !bucket) return 'Organisation und Bucket dürfen nicht leer sein';
    setSetting(db, 'influx_url', url); setSetting(db, 'influx_org', org); setSetting(db, 'influx_bucket', bucket);
    if (token) { setSetting(db, 'influx_token', token); bridge.setWriteToken(''); } // ein neuer gemeinsamer Token ersetzt einen alten Schreib-Token
    applyConn(); cache.clear();
    return null;
  }
  const bridge = createBridge(db, { ic, onConsumers: () => { refreshSeries(); cache.clear(); warm(); } });
  const stdPairs = () => Object.entries(ic.series).map(([k, x]) => ({ k, m: x.m, f: x.f }));

  const send = (res, code, body, headers = {}) => {
    const isStr = typeof body === 'string' || Buffer.isBuffer(body);
    res.writeHead(code, { 'Content-Type': isStr ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(isStr ? body : JSON.stringify(body));
  };
  const cookie = req => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).map(c => c.split('=')).filter(c => c[0]));
  const isAdmin = req => verifySession(cookie(req).sp_session, secret);
  const body = req => new Promise((ok, no) => {
    let s = ''; req.on('data', d => { s += d; if (s.length > 1e6) { no(new Error('zu groß')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(new Error('ungültiges JSON')); } });
  });

  // Historie liegt als Stundenwerte in SQLite (store.js) und wird im Hintergrund aktuell gehalten.
  const store = createStore(db, { ic, fetchHours, historyStart: dayStart(HISTORY_FROM, cfg.tz) });
  const allPairs = () => [...stdPairs(), ...getConsumers(db).map(c => ({ k: 'c' + c.id, m: c.measurement, f: c.field }))];
  const refreshSeries = () => store.setWanted(allPairs().map(p => ({ m: p.m, f: p.f })));
  refreshSeries();
  const fc = createForecast(db, { tz: cfg.tz, fetchFn: fcFetch });
  // Eigene, lernende Prognose (Open-Meteo + eigene Messwerte). Erzeugung je Stunde in kW aus dem Stundenspeicher.
  const pvKey = () => `${ic.series.pv.m}/${ic.series.pv.f}`;
  async function readPv(start, stop) {
    const map = new Map();
    await store.readHours({ [pvKey()]: 'pv' }, start, stop, h => { if (h.v.pv != null) map.set(h.t, h.v.pv); });
    return map;
  }
  const firstPvDay = () => {
    const id = db.prepare('SELECT id FROM series WHERE key=?').get(pvKey())?.id;
    const t = id == null ? null : db.prepare('SELECT MIN(t) t FROM hours WHERE series=? AND v>0').get(id)?.t;
    return t ? localDate(t, cfg.tz) : HISTORY_FROM;
  };
  const own = createOwnForecast(db, {
    tz: cfg.tz, fetchFn: fcFetch, readPv, ready: () => store.status().ready, historyFrom: firstPvDay,
    site: () => { try { return JSON.parse(getSetting(db, 'fc_site') || 'null'); } catch { return null; } }, ...ownOpts,
  });

  // Schwere Rechnungen (Gesamt, Jahr) laufen nacheinander, nie gleichzeitig: hält den Speicher klein.
  let queue = Promise.resolve();
  const serial = fn => { const r = queue.then(fn); queue = r.catch(() => {}); return r; };

  async function compute(range, date, until, gran, prices, consumers) {
    const r = rangeFor(range, date, cfg.tz, until), now = Date.now(), st = store.status(now);
    const nameOf = Object.fromEntries(allPairs().map(p => [`${p.m}/${p.f}`, p.k]));
    const b = makeBuilder({ prices, consumers, tz: cfg.tz, gran });
    await store.readHours(nameOf, r.start, Math.min(r.stop, now + 36e5), h => b.add(h));
    return { range, from: r.from, to: r.to, gran, consumers, ...b.result(), building: r.start < st.from ? { progress: st.progress } : null };
  }

  async function rangeData(range, date, granOverride, until) {
    const feed = settings().feed_ct;
    const prices = getPrices(db).map(p => ({ ...p, feed_ct: feed })), consumers = getConsumers(db);
    const r = rangeFor(range, date, cfg.tz, until), gran = granOverride || r.gran, now = Date.now();
    // Gesamt nach Monaten = Tageswerte zusammengefasst, so gibt es für "Gesamt" nur einen Rechendurchlauf.
    if (range === 'all' && gran === 'month') { const d = await rangeData('all', date, 'day'); return { ...d, gran: 'month', buckets: rollupMonths(d.buckets) }; }
    const key = JSON.stringify([range, range === 'all' ? '' : date, range === 'custom' ? r.to : '', gran, prices, consumers]);
    const hit = cache.get(key), heavy = range === 'all' || range === 'year' || (range === 'custom' && gran === 'month');
    if (hit && (hit.ver === store.version || (hit.complete && r.stop < now - 50 * 36e5))) return hit.val;
    const job = () => {
      if (!inflight.has(key)) {
        const run = async () => { const ver = store.version, val = await compute(range, date, until, gran, prices, consumers); cache.set(key, { val, ver, complete: !val.building }); if (cache.size > 200) cache.delete(cache.keys().next().value); return val; };
        const p = (heavy ? serial(run) : Promise.resolve().then(run)).finally(() => inflight.delete(key));
        inflight.set(key, p);
      }
      return inflight.get(key);
    };
    // Gesamt/Jahr: sofort den letzten Stand liefern und im Hintergrund neu rechnen.
    if (hit && heavy) { job().catch(e => console.warn('Rechnung:', e.message)); return hit.val; }
    return job();
  }

  // Gesamt und Rekorde vorab rechnen, damit schon der erste Aufruf sofort antwortet (höchstens einmal pro Minute).
  let lastWarm = 0, warmTimer = null;
  const warm = () => {
    if (warmTimer) return;
    warmTimer = setTimeout(async () => {
      warmTimer = null; lastWarm = Date.now();
      try { await records(); } catch (e) { console.warn('Vorberechnung:', e.message); }
    }, Math.max(0, 60e3 - (Date.now() - lastWarm)));
    warmTimer.unref?.();
  };
  store.onChange(warm);

  async function records() {
    const today = localDate(Date.now(), cfg.tz);
    const d = await rangeData('all', today, 'day'), m = { buckets: rollupMonths(d.buckets) };
    const best = (buckets, f, min) => { let b = null; for (const x of buckets) if (x[f] != null && x.hours >= min && (!b || x[f] > b.v)) b = { key: x.key, v: x[f] }; return b; };
    const full = d.buckets.filter(x => x.key !== today);
    return {
      day: { pv: best(full, 'pv', 20), house: best(full, 'house', 20), import: best(full, 'import', 20), export: best(full, 'export', 20) },
      month: { pv: best(m.buckets.slice(0, -1), 'pv', 600), house: best(m.buckets.slice(0, -1), 'house', 600), import: best(m.buckets.slice(0, -1), 'import', 600), export: best(m.buckets.slice(0, -1), 'export', 600) },
    };
  }

  async function live() {
    const consumers = getConsumers(db);
    const pairs = [...stdPairs(), ...consumers.map(c => ({ k: 'c' + c.id, m: c.measurement, f: c.field }))];
    const rows = await fetchLast(ic, pairs.map(p => ({ m: p.m, f: p.f })));
    const names = Object.fromEntries(pairs.map(p => [`${p.m}/${p.f}`, p.k]));
    const v = {}; let newest = 0;
    for (const x of rows) { const n = names[x.key]; if (n) { v[n] = x.v; newest = Math.max(newest, x.t); } }
    return { values: v, ageSec: newest ? Math.round((Date.now() - newest) / 1000) : null, consumers };
  }

  const validPrice = p => DATE.test(p.valid_from) && [p.buy_ct, p.base_eur_month].every(x => typeof x === 'number' && isFinite(x) && x >= 0);
  const validCons = c => typeof c.name === 'string' && c.name.trim() && typeof c.measurement === 'string' && c.measurement && typeof c.field === 'string' && c.field && /^#[0-9a-fA-F]{6}$/.test(c.color || '#f59e0b') && (c.iob_id == null || c.iob_id === '' || (typeof c.iob_id === 'string' && c.iob_id.length < 300 && !/\s/.test(c.iob_id)));

  async function api(req, res, url) {
    const p = url.pathname, m = req.method;
    if (p === '/api/login' && m === 'POST') {
      const ip = req.socket.remoteAddress;
      if (limiter.blocked(ip)) return send(res, 429, { error: 'Zu viele Versuche, bitte später erneut.' });
      const b = await body(req);
      if (!verifyHash(b.password ?? '', getSetting(db, 'admin_hash'))) { limiter.fail(ip); return send(res, 401, { error: 'Passwort falsch' }); }
      limiter.reset(ip);
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookieFor() });
    }
    // Ersteinrichtung im Browser: nur solange noch kein Passwort gesetzt ist.
    if (p === '/api/setup' && m === 'POST') {
      if (hasPassword()) return send(res, 403, { error: 'Schon eingerichtet' });
      const b = await body(req);
      if (typeof b.password !== 'string' || b.password.length < 6) return send(res, 400, { error: 'Das Passwort braucht mindestens 6 Zeichen' });
      if (!String(b.token ?? '').trim() && !ic.token) return send(res, 400, { error: 'Bitte den InfluxDB-Token eintragen' });
      const err = saveConn(b); if (err) return send(res, 400, { error: err });
      setSetting(db, 'admin_hash', hashPassword(b.password));
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookieFor() });
    }
    // Bote-Skript aus ioBroker: meldet sich mit eigenem Schlüssel statt Login.
    if (p.startsWith('/api/bridge/')) {
      if (m !== 'POST') return send(res, 405, { error: 'POST erwartet' });
      if (!bridge.keyOk(req.headers['x-solarpilot-key'])) return send(res, 401, { error: 'Schlüssel falsch. Skript in SolarPilot neu herunterladen.' });
      const b = await body(req);
      if (p === '/api/bridge/poll') return send(res, 200, bridge.poll(b));
      const fn = { '/api/bridge/candidates': bridge.candidates, '/api/bridge/tree': bridge.tree }[p];
      if (!fn) return send(res, 404, { error: 'nicht gefunden' });
      const err = fn(b); return err ? send(res, 400, { error: err }) : send(res, 200, { ok: true });
    }
    if (p === '/api/logout' && m === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': 'sp_session=; Path=/; HttpOnly; Max-Age=0' });
    const admin = isAdmin(req);
    if (p === '/api/me') return send(res, 200, { admin, loginRequired: !cfg.publicView, configured: hasPassword(), setupNeeded: !hasPassword(), tokenSet: !!ic.token, version: VERSION });
    if (!admin && !(cfg.publicView && m === 'GET' && (p === '/api/live' || p === '/api/range' || p === '/api/prices' || p === '/api/consumers' || p === '/api/settings' || p === '/api/records' || p === '/api/forecast'))) return send(res, 401, { error: 'Login nötig' });
    if (p === '/api/live' && m === 'GET') return send(res, 200, await live());
    if (p === '/api/range' && m === 'GET') {
      const range = url.searchParams.get('range') || 'day';
      const date = url.searchParams.get('date') || localDate(Date.now(), cfg.tz);
      const to = url.searchParams.get('to');
      if (!DATE.test(date) || (to && !DATE.test(to))) return send(res, 400, { error: 'Datum ungültig' });
      if (!['day', 'week', 'month', 'year', 'all', 'custom'].includes(range)) return send(res, 400, { error: 'Zeitraum ungültig' });
      const d = await rangeData(range, date, null, to);
      const a = dayStart(d.from, cfg.tz), b = dayStart(d.to, cfg.tz);
      // Heute im Tagesdiagramm: dieselbe Zahl wie in der Prognose-Karte (schon erzeugt + Vorhersage für den Rest).
      const today = localDate(Date.now(), cfg.tz), expectedToday = range === 'day' && d.from === today && own.has() ? own.days().find(x => x.date === today)?.kwh ?? null : null;
      return send(res, 200, { ...d, expectedToday, forecast: range === 'all' ? null : own.has() ? own.forRange(a, b, d.gran) : fc.forRange(a, b, d.gran) });
    }
    if (p === '/api/forecast' && m === 'GET') {
      const i = fc.info(), o = own.info(), today = localDate(Date.now(), cfg.tz);
      const days = o.active ? o.days : i.days;
      let actual = null, acc = {};
      if (days.some(x => x.date === today)) try { actual = (await rangeData('day', today)).totals.pv; } catch { /* egal */ }
      try { acc = await own.accuracy(); } catch { /* egal */ }
      return send(res, 200, { ...i, site: admin ? i.site : undefined, today, actualToday: actual, source: o.active ? 'own' : 'fs', days, fsDays: i.days, fsLastOk: i.lastOk, fsError: i.error, own: o, acc });
    }
    if (p.startsWith('/api/forecast/')) {
      if (!admin) return send(res, 401, { error: 'Login nötig' });
      if (p === '/api/forecast/site' && m === 'PUT') { const err = fc.saveSite(await body(req)); if (!err) own.siteChanged(); return err ? send(res, 400, { error: err }) : send(res, 200, fc.info()); }
      if (p === '/api/forecast/refresh' && m === 'POST') {
        const r = fc.manual(); if (typeof r === 'string') return send(res, 429, { error: r });
        own.tick();
        await r; return send(res, 200, fc.info());
      }
      if (p === '/api/forecast/geocode' && m === 'GET') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
        if (q.length < 2) return send(res, 400, { error: 'Bitte Ort oder Postleitzahl eingeben' });
        try { return send(res, 200, await fc.geocode(q)); } catch (e) { return send(res, 502, { error: e.message }); }
      }
      return send(res, 404, { error: 'nicht gefunden' });
    }
    if (p.startsWith('/api/iob')) {
      if (!admin) return send(res, 401, { error: 'Login nötig' });
      if (p === '/api/iob' && m === 'GET') return send(res, 200, bridge.info());
      if (p === '/api/iob/candidates' && m === 'GET') return send(res, 200, bridge.candidateList());
      if (p === '/api/iob/scan' && m === 'POST') return send(res, 200, { requested: bridge.requestScan() });
      if (p === '/api/iob/tree' && m === 'POST') return send(res, 200, { requested: bridge.requestTree() });
      if (p === '/api/iob/tree' && m === 'GET') return send(res, 200, bridge.browse(url.searchParams.get('prefix') || '', (url.searchParams.get('q') || '').trim().slice(0, 100)));
      if (p === '/api/iob/token' && m === 'PUT') { const b = await body(req); bridge.setWriteToken(b.clear ? '' : b.token); return send(res, 200, bridge.info()); }
      if (p === '/api/iob/key' && m === 'POST') { bridge.newKey(); return send(res, 200, bridge.info()); }
      if (p === '/api/iob/script' && m === 'GET') {
        const text = bridge.script(url.searchParams.get('url'));
        if (!text) return send(res, 400, { error: 'Adresse muss mit http:// oder https:// beginnen, z. B. http://192.168.178.27:8090' });
        return send(res, 200, text, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Disposition': 'attachment; filename="solarpilot-bote.js"' });
      }
      return send(res, 404, { error: 'nicht gefunden' });
    }
    if (p === '/api/update') {
      if (!admin) return send(res, 401, { error: 'Login nötig' });
      if (!updater) return send(res, 200, { enabled: false, running: VERSION });
      if (m === 'GET') return send(res, 200, await updater('status'));
      if (m === 'POST') {
        const b = await body(req);
        if (!['check', 'install', 'auto'].includes(b.action) || (b.action === 'auto' && typeof b.auto !== 'boolean')) return send(res, 400, { error: 'Aktion ungültig' });
        return send(res, 200, await updater(b.action, { auto: b.auto }));
      }
    }
    if (p === '/api/connection' && m === 'GET') return send(res, 200, connInfo());
    if (p === '/api/records' && m === 'GET') return send(res, 200, await records());
    if (p === '/api/settings' && m === 'GET') return send(res, 200, settings());
    if (p === '/api/settings' && m === 'PUT') {
      const b = await body(req);
      const ok = v => typeof v === 'number' && isFinite(v) && v >= 0;
      if (!ok(b.feed_ct) || !(b.invest_eur === null || ok(b.invest_eur))) return send(res, 400, { error: 'Werte ungültig' });
      setSetting(db, 'feed_ct', String(b.feed_ct)); setSetting(db, 'invest_eur', b.invest_eur === null ? '' : String(b.invest_eur)); cache.clear(); warm();
      return send(res, 200, settings());
    }
    if (p === '/api/prices' && m === 'GET') return send(res, 200, getPrices(db));
    if (p === '/api/consumers' && m === 'GET') return send(res, 200, getConsumers(db));
    if (m === 'PUT' || (p === '/api/schema')) {
      if (p === '/api/prices') {
        const list = await body(req);
        if (!Array.isArray(list) || !list.every(validPrice) || new Set(list.map(x => x.valid_from)).size !== list.length) return send(res, 400, { error: 'Preise ungültig (Datum doppelt oder Zahl fehlt)' });
        setPrices(db, list); cache.clear(); warm(); return send(res, 200, getPrices(db));
      }
      if (p === '/api/consumers') {
        const list = await body(req);
        if (!Array.isArray(list) || !list.every(validCons)) return send(res, 400, { error: 'Verbraucher ungültig' });
        setConsumers(db, list.map(c => ({ ...c, color: c.color || '#f59e0b' }))); refreshSeries(); cache.clear(); warm(); return send(res, 200, getConsumers(db));
      }
      if (p === '/api/connection') {
        const err = saveConn(await body(req)); if (err) return send(res, 400, { error: err });
        return send(res, 200, connInfo());
      }
      if (p === '/api/password') {
        const b = await body(req), ip = req.socket.remoteAddress;
        if (limiter.blocked(ip)) return send(res, 429, { error: 'Zu viele Versuche, bitte später erneut.' });
        if (!verifyHash(b.current ?? '', getSetting(db, 'admin_hash'))) { limiter.fail(ip); return send(res, 401, { error: 'Aktuelles Passwort falsch' }); }
        if (typeof b.password !== 'string' || b.password.length < 6) return send(res, 400, { error: 'Das neue Passwort braucht mindestens 6 Zeichen' });
        setSetting(db, 'admin_hash', hashPassword(b.password));
        // Neuer Sitzungsschlüssel: alle anderen angemeldeten Geräte müssen sich neu anmelden (außer bei fest gesetztem SESSION_SECRET).
        if (!cfg.sessionSecret) { secret = newSecret(); setSetting(db, 'session_secret', secret); }
        return send(res, 200, { ok: true }, { 'Set-Cookie': cookieFor() });
      }
      if (p === '/api/schema') return send(res, 200, { expected: Object.values(ic.series).map(x => `${x.m}.${x.f}`), found: await fetchSchema(ic) });
    }
    return send(res, 404, { error: 'nicht gefunden' });
  }

  async function serveStatic(req, res, pathname) {
    const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
    try {
      const data = await readFile(join(PUB, rel));
      const etag = '"' + createHash('sha1').update(data).digest('hex').slice(0, 16) + '"';
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME[extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag });
      res.end(data);
    } catch { send(res, 404, 'nicht gefunden'); }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && !(req.headers['content-type'] || '').startsWith('application/json') && url.pathname !== '/api/logout') return send(res, 415, { error: 'JSON erwartet' });
        return await api(req, res, url);
      }
      await serveStatic(req, res, url.pathname);
    } catch (e) { send(res, 500, { error: e.message }); }
  });
  return { server, db, store, refreshSeries, fc, own };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = loadConfig();
  const { server, db, store, refreshSeries, fc, own } = createApp(cfg);
  if (!getSetting(db, 'admin_hash')) console.warn('Noch nicht eingerichtet: bitte SolarPilot im Browser öffnen und die Ersteinrichtung ausfüllen.');
  else if (!cfg.influx.token) console.warn('InfluxDB-Token fehlt: keine Daten (Einstellungen → Zugang und Datenquelle).');
  db.exec("UPDATE consumers SET measurement='custom_01', field='power' WHERE measurement='SENEC' AND field='custom_power_01'");
  db.exec("UPDATE consumers SET measurement='custom_02', field='power' WHERE measurement='SENEC' AND field='custom_power_02'");
  if (!getConsumers(db).length) setConsumers(db, [
    { name: 'Klima Büro', measurement: 'custom_01', field: 'power', color: '#f59e0b' },
    { name: 'Klima Schlafzimmer', measurement: 'custom_02', field: 'power', color: '#22d3ee' },
  ]);
  refreshSeries();
  store.start();
  fc.start();
  own.start();
  server.listen(cfg.port, () => { console.log(`SolarPilot ${VERSION} läuft auf Port ${cfg.port}`); process.send?.({ type: 'ready', version: VERSION }); });
  // Ohne Starter (z. B. Starter beendet) nicht verwaist weiterlaufen.
  process.on('disconnect', () => process.exit(0));
}
