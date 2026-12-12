import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb, getPrices, setPrices, getConsumers, setConsumers, getSetting, setSetting } from './db.js';
import { checkPassword, makeSession, verifySession, newSecret, makeLimiter } from './auth.js';
import * as influx from './influx.js';
import { rangeFor, localDate, buildBuckets } from './calc.js';

const PUB = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function createApp(cfg, { fetchHours = influx.hourly, fetchLast = influx.last, fetchSchema = influx.schema, fetchPlugs = influx.discoverPlugs } = {}) {
  const db = openDb(cfg.dataDir);
  let secret = cfg.sessionSecret || getSetting(db, 'session_secret');
  if (!secret) { secret = newSecret(); setSetting(db, 'session_secret', secret); }
  // Einspeisevergütung ist ein einzelner Wert (Einstellung); alter Wert aus dem neuesten Preis-Zeitraum wird übernommen.
  if (getSetting(db, 'feed_ct') == null) { const last = getPrices(db).at(-1); if (last) setSetting(db, 'feed_ct', String(last.feed_ct)); }
  const settings = () => ({ feed_ct: Number(getSetting(db, 'feed_ct') ?? 0), invest_eur: getSetting(db, 'invest_eur') == null || getSetting(db, 'invest_eur') === '' ? null : Number(getSetting(db, 'invest_eur')) });
  const limiter = makeLimiter();
  const cache = new Map(), inflight = new Map();
  const ic = cfg.influx;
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

  async function rangeData(range, date, granOverride) {
    const feed = settings().feed_ct;
    const prices = getPrices(db).map(p => ({ ...p, feed_ct: feed })), consumers = getConsumers(db);
    const r = rangeFor(range, date, cfg.tz);
    if (granOverride) r.gran = granOverride;
    const now = Date.now();
    const key = JSON.stringify([range, date, r.gran, prices, consumers]);
    const hit = cache.get(key);
    const past = r.stop < now - 36e5, slow = range === 'all' || range === 'year';
    if (hit && now - hit.at < (past ? 3600e3 : slow ? 600e3 : 30e3)) return hit.val;
    if (inflight.has(key)) return inflight.get(key);
    const job = (async () => {
    const pairs = [...stdPairs(), ...consumers.map(c => ({ k: 'c' + c.id, m: c.measurement, f: c.field }))];
    const rows = await fetchHours(ic, pairs.map(p => ({ m: p.m, f: p.f })), new Date(r.start).toISOString(), new Date(Math.min(r.stop, now + 36e5)).toISOString());
    const keyToName = Object.fromEntries(pairs.map(p => [`${p.m}/${p.f}`, p.k]));
    const byHour = new Map();
    for (const x of rows) {
      const name = keyToName[x.key]; if (!name) continue;
      if (!byHour.has(x.t)) byHour.set(x.t, {});
      byHour.get(x.t)[name] = name === 'soc' ? x.v : x.v / 1000; // W -> kW, entspricht kWh pro Stunde
    }
    const hours = [...byHour.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v }));
    const val = { range, from: r.from, to: r.to, gran: r.gran, consumers, ...buildBuckets(hours, { prices, consumers, tz: cfg.tz, gran: r.gran }) };
    cache.set(key, { at: now, val });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return val;
    })();
    inflight.set(key, job);
    try { return await job; } finally { inflight.delete(key); }
  }

  async function records() {
    const today = localDate(Date.now(), cfg.tz);
    const [d, m] = await Promise.all([rangeData('all', today, 'day'), rangeData('all', today, 'month')]);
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
  const validCons = c => typeof c.name === 'string' && c.name.trim() && typeof c.measurement === 'string' && c.measurement && typeof c.field === 'string' && c.field && /^#[0-9a-fA-F]{6}$/.test(c.color || '#f59e0b');

  async function api(req, res, url) {
    const p = url.pathname, m = req.method;
    if (p === '/api/login' && m === 'POST') {
      const ip = req.socket.remoteAddress;
      if (limiter.blocked(ip)) return send(res, 429, { error: 'Zu viele Versuche, bitte später erneut.' });
      const b = await body(req);
      if (!checkPassword(b.password ?? '', cfg.adminPassword)) { limiter.fail(ip); return send(res, 401, { error: 'Passwort falsch' }); }
      limiter.reset(ip);
      return send(res, 200, { ok: true }, { 'Set-Cookie': `sp_session=${makeSession(secret)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 86400}${cfg.secureCookie ? '; Secure' : ''}` });
    }
    if (p === '/api/logout' && m === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': 'sp_session=; Path=/; HttpOnly; Max-Age=0' });
    const admin = isAdmin(req);
    if (p === '/api/me') return send(res, 200, { admin, loginRequired: !cfg.publicView, configured: !!cfg.adminPassword, tokenSet: !!ic.token });
    if (!admin && !(cfg.publicView && m === 'GET' && (p === '/api/live' || p === '/api/range' || p === '/api/prices' || p === '/api/consumers' || p === '/api/settings' || p === '/api/records'))) return send(res, 401, { error: 'Login nötig' });
    if (p === '/api/live' && m === 'GET') return send(res, 200, await live());
    if (p === '/api/range' && m === 'GET') {
      const range = url.searchParams.get('range') || 'day';
      const date = url.searchParams.get('date') || localDate(Date.now(), cfg.tz);
      if (!DATE.test(date)) return send(res, 400, { error: 'Datum ungültig' });
      return send(res, 200, await rangeData(range, date));
    }
    if (p === '/api/discover' && m === 'GET') return admin ? send(res, 200, await fetchPlugs(ic)) : send(res, 401, { error: 'Login nötig' });
    if (p === '/api/records' && m === 'GET') return send(res, 200, await records());
    if (p === '/api/settings' && m === 'GET') return send(res, 200, settings());
    if (p === '/api/settings' && m === 'PUT') {
      const b = await body(req);
      const ok = v => typeof v === 'number' && isFinite(v) && v >= 0;
      if (!ok(b.feed_ct) || !(b.invest_eur === null || ok(b.invest_eur))) return send(res, 400, { error: 'Werte ungültig' });
      setSetting(db, 'feed_ct', String(b.feed_ct)); setSetting(db, 'invest_eur', b.invest_eur === null ? '' : String(b.invest_eur)); cache.clear();
      return send(res, 200, settings());
    }
    if (p === '/api/prices' && m === 'GET') return send(res, 200, getPrices(db));
    if (p === '/api/consumers' && m === 'GET') return send(res, 200, getConsumers(db));
    if (m === 'PUT' || (p === '/api/schema')) {
      if (p === '/api/prices') {
        const list = await body(req);
        if (!Array.isArray(list) || !list.every(validPrice) || new Set(list.map(x => x.valid_from)).size !== list.length) return send(res, 400, { error: 'Preise ungültig (Datum doppelt oder Zahl fehlt)' });
        setPrices(db, list); cache.clear(); return send(res, 200, getPrices(db));
      }
      if (p === '/api/consumers') {
        const list = await body(req);
        if (!Array.isArray(list) || !list.every(validCons)) return send(res, 400, { error: 'Verbraucher ungültig' });
        setConsumers(db, list.map(c => ({ ...c, color: c.color || '#f59e0b' }))); cache.clear(); return send(res, 200, getConsumers(db));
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
  // Lange Auswertungen im Hintergrund vorwärmen, damit Finanzen und Vergleich sofort laden.
  const warm = () => { const today = localDate(Date.now(), cfg.tz); records().catch(() => {}); rangeData('all', today).catch(() => {}); };
  return { server, db, warm };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = loadConfig();
  if (!cfg.adminPassword) console.warn('ADMIN_PASSWORD fehlt: Login nicht möglich.');
  if (!cfg.influx.token) console.warn('INFLUX_TOKEN fehlt: keine Daten.');
  const { server, db, warm } = createApp(cfg);
  db.exec("UPDATE consumers SET measurement='custom_01', field='power' WHERE measurement='SENEC' AND field='custom_power_01'");
  db.exec("UPDATE consumers SET measurement='custom_02', field='power' WHERE measurement='SENEC' AND field='custom_power_02'");
  if (!getConsumers(db).length) setConsumers(db, [
    { name: 'Klima Büro', measurement: 'custom_01', field: 'power', color: '#f59e0b' },
    { name: 'Klima Schlafzimmer', measurement: 'custom_02', field: 'power', color: '#22d3ee' },
  ]);
  server.listen(cfg.port, () => { console.log(`SolarPilot läuft auf Port ${cfg.port}`); setTimeout(warm, 5000); setInterval(warm, 540e3); });
}
