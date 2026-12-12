// Solarprognose über Forecast.Solar (öffentlicher Zugang: ohne Anmeldung, ohne Schlüssel, wenige Abrufe je Stunde erlaubt).
// Je Dachfläche ein Abruf, Ergebnis als Stundenmittel (W) in SQLite. Die Ansichten lesen nur den Speicher.
// Abruf höchstens alle 2 Stunden und nur tagsüber; bei "zu viele Abrufe" wird bis zur freigegebenen Zeit gewartet.
import { localDate, dayStart, addDays } from './calc.js';

const H = 36e5, EVERY = 2 * H, MIN_GAP = 10 * 60e3;
const floorHour = t => Math.floor(t / H) * H;

// Zeitstempel aus Forecast.Solar: Zahl (Sekunden) oder Text mit Zeitzone (time=iso8601).
export function parseStamp(k) {
  if (/^\d+$/.test(k)) { const n = Number(k); return n > 1e12 ? n : n * 1000; }
  const t = Date.parse(k); return Number.isFinite(t) ? t : null;
}
// Momentanwerte (W) an Stützpunkten → Energie je Stunde (Trapez), ergibt das Stundenmittel in W.
export function wattsToHours(watts) {
  const pts = Object.entries(watts || {}).map(([k, v]) => [parseStamp(k), Number(v)]).filter(([t, v]) => t != null && Number.isFinite(v)).sort((a, b) => a[0] - b[0]);
  const out = new Map();
  for (let i = 1; i < pts.length; i++) {
    const [t0, w0] = pts[i - 1], [t1, w1] = pts[i];
    if (t1 - t0 > 3 * H || (w0 <= 0 && w1 <= 0)) continue; // Nacht oder Lücke
    for (let a = t0; a < t1;) {
      const h = floorHour(a), b = Math.min(t1, h + H);
      const wa = w0 + (w1 - w0) * (a - t0) / (t1 - t0), wb = w0 + (w1 - w0) * (b - t0) / (t1 - t0);
      out.set(h, (out.get(h) || 0) + (wa + wb) / 2 * (b - a) / H);
      a = b;
    }
  }
  return out; // Stunde (ms) → W im Mittel
}

export function validSite(s) {
  if (!s || typeof s !== 'object') return 'Angaben fehlen';
  const n = v => typeof v === 'number' && Number.isFinite(v);
  if (!n(s.lat) || !n(s.lon) || Math.abs(s.lat) > 90 || Math.abs(s.lon) > 180) return 'Standort fehlt oder ist ungültig';
  if (!Array.isArray(s.planes) || !s.planes.length) return 'Bitte mindestens eine Dachfläche eintragen';
  if (s.planes.length > 4) return 'Höchstens 4 Dachflächen';
  for (const p of s.planes) {
    if (!n(p.dec) || p.dec < 0 || p.dec > 90) return 'Neigung muss zwischen 0 und 90 Grad liegen';
    if (!n(p.az) || p.az < -180 || p.az > 180) return 'Ausrichtung ungültig';
    if (!n(p.kwp) || p.kwp <= 0 || p.kwp > 100) return 'Leistung (kWp) muss größer als 0 sein';
  }
  return null;
}

export function createForecast(db, { tz, fetchFn = fetch, base = 'https://api.forecast.solar', geoBase = 'https://geocoding-api.open-meteo.com', log = console, now = () => Date.now() }) {
  db.exec('CREATE TABLE IF NOT EXISTS forecast(t INTEGER PRIMARY KEY, w REAL NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID');
  const get = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? null;
  const set = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
  const site = () => { try { return JSON.parse(get('fc_site') || 'null'); } catch { return null; } };
  const st = { lastTry: 0, lastOk: Number(get('fc_at') || 0), error: null, blockedUntil: 0, running: null };
  let timer = null, version = 0;
  const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }); // einmal anlegen (Speicher)

  async function getJson(url) {
    const r = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => null);
    if (r.status === 429) {
      const reset = Number(r.headers.get('x-ratelimit-reset')); // Sekunden bis zur Freigabe
      st.blockedUntil = now() + (Number.isFinite(reset) && reset > 0 ? reset * 1000 : H);
      throw new Error('Forecast.Solar: zu viele Abrufe, nächster Versuch später');
    }
    if (!r.ok) throw new Error(`Forecast.Solar: ${j?.message?.text || 'Fehler ' + r.status}`);
    return j;
  }

  // Alle Dachflächen nacheinander abrufen, erst bei vollständigem Ergebnis speichern.
  async function fetchNow() {
    const s = site(); if (!s || validSite(s)) return false;
    st.lastTry = now();
    const sum = new Map();
    for (const p of s.planes) {
      const url = `${base}/estimate/${s.lat.toFixed(4)}/${s.lon.toFixed(4)}/${Math.round(p.dec)}/${Math.round(p.az)}/${p.kwp}?time=iso8601`;
      const j = await getJson(url);
      for (const [t, w] of wattsToHours(j?.result?.watts)) sum.set(t, (sum.get(t) || 0) + w);
    }
    if (!sum.size) throw new Error('Forecast.Solar hat keine Werte geliefert');
    const at = now(), first = Math.min(...sum.keys()), last = Math.max(...sum.keys());
    db.exec('BEGIN');
    try {
      // Zukünftige Stunden des abgerufenen Zeitraums ersetzen (auch Stunden, die jetzt 0 sind).
      db.prepare('DELETE FROM forecast WHERE t>=? AND t<=?').run(Math.max(first, floorHour(at)), last);
      const up = db.prepare('INSERT INTO forecast(t,w,at) VALUES(?,?,?) ON CONFLICT(t) DO UPDATE SET w=excluded.w, at=excluded.at');
      for (const [t, w] of sum) up.run(t, Math.round(w * 10) / 10, at);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    st.lastOk = at; st.error = null; set('fc_at', String(at)); version++;
    return true;
  }
  // Knopf „Jetzt abrufen“: höchstens alle 10 Minuten, und nicht während der Anbieter sperrt.
  function manual() {
    const t = now();
    if (t < st.blockedUntil) return `Forecast.Solar lässt gerade keine Abrufe zu, wieder ab ${new Date(st.blockedUntil).toLocaleTimeString('de-DE', { timeZone: tz, hour: '2-digit', minute: '2-digit' })} Uhr`;
    if (t - st.lastTry < MIN_GAP) return `Bitte in ${Math.ceil((MIN_GAP - (t - st.lastTry)) / 60e3)} Minuten noch einmal (Abrufe sind begrenzt)`;
    return refresh();
  }
  function refresh() {
    if (!st.running) st.running = fetchNow().catch(e => { st.error = e.message; log.warn?.('Prognose:', e.message); return false; }).finally(() => { st.running = null; });
    return st.running;
  }
  // Fällig: Standort eingerichtet, tagsüber (5–22 Uhr), letzter Erfolg älter als 2 h, nicht gesperrt, letzter Versuch > 10 min her.
  function due(t = now()) {
    const s = site(); if (!s || validSite(s)) return false;
    const hour = Number(hourFmt.format(t));
    return hour >= 5 && hour < 22 && t - st.lastOk >= EVERY && t >= st.blockedUntil && t - st.lastTry >= MIN_GAP;
  }
  function start() {
    const tick = () => { if (due()) refresh(); };
    setTimeout(tick, 20e3).unref?.();
    timer = setInterval(tick, 5 * 60e3); timer.unref?.();
  }
  const stop = () => clearInterval(timer);

  function saveSite(s) {
    const err = validSite(s); if (err) return err;
    const clean = { place: String(s.place || '').slice(0, 120), lat: s.lat, lon: s.lon, planes: s.planes.map(p => ({ name: String(p.name || '').slice(0, 40), dec: p.dec, az: p.az, kwp: p.kwp })) };
    const changed = JSON.stringify(clean) !== get('fc_site');
    set('fc_site', JSON.stringify(clean));
    // Geänderte Anlagendaten: alte Vorhersage für die Zukunft verwerfen und gleich neu holen (wenn der Anbieter nicht gerade sperrt).
    if (changed) { db.prepare('DELETE FROM forecast WHERE t>=?').run(floorHour(now())); st.lastOk = 0; version++; }
    st.lastTry = 0; st.error = null;
    if (now() >= st.blockedUntil) refresh();
    return null;
  }

  // Ort oder PLZ → Koordinaten (Open-Meteo, ohne Schlüssel).
  async function geocode(q) {
    const r = await fetchFn(`${geoBase}/v1/search?name=${encodeURIComponent(q)}&count=6&language=de&format=json`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Ortssuche nicht erreichbar (' + r.status + ')');
    const j = await r.json();
    return (j.results || []).map(x => ({ name: x.name, region: [x.postcodes?.[0], x.admin1, x.country].filter(Boolean).join(', '), lat: Math.round(x.latitude * 1e4) / 1e4, lon: Math.round(x.longitude * 1e4) / 1e4 }));
  }

  // Stundenwerte im Zeitraum: Schlüssel wie die Diagramm-Buckets (Stunde = ISO-Zeit, Tag = lokales Datum), Werte in kWh.
  function forRange(start, stop, gran) {
    if (gran !== 'hour' && gran !== 'day') return null;
    const rows = db.prepare('SELECT t, w FROM forecast WHERE t>=? AND t<? ORDER BY t').all(start, stop);
    if (!rows.length) return null;
    const out = {};
    for (const r of rows) { const k = gran === 'hour' ? new Date(r.t).toISOString() : localDate(r.t, tz); out[k] = (out[k] || 0) + r.w / 1000; }
    for (const k in out) out[k] = Math.round(out[k] * 1000) / 1000;
    return out;
  }
  // Heute und die nächsten Tage in kWh.
  function days() {
    const today = localDate(now(), tz), res = [];
    for (let i = 0; i < 3; i++) {
      const d = addDays(today, i), a = dayStart(d, tz), b = dayStart(addDays(d, 1), tz);
      const r = db.prepare('SELECT COUNT(*) n, SUM(w) s FROM forecast WHERE t>=? AND t<?').get(a, b);
      if (r.n) res.push({ date: d, kwh: Math.round(r.s) / 1000 });
    }
    return res;
  }
  function info() {
    const s = site();
    return { configured: !!s && !validSite(s), site: s, lastOk: st.lastOk || null, error: st.error, blockedUntil: st.blockedUntil > now() ? st.blockedUntil : null, days: days(), version };
  }
  return { start, stop, refresh, manual, due, saveSite, geocode, forRange, info, get version() { return version; } };
}
