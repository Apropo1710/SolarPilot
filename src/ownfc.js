// Eigene, lernende Solarprognose mit Wetterdaten von Open-Meteo (kostenlos, ohne Anmeldung).
// - Vorhersage: Einstrahlung in 15-Minuten-Schritten (für Deutschland aus dem Modell des Deutschen Wetterdienstes), stündlich neu.
// - Lernen: frühere Vorhersagen aus dem Archiv von Open-Meteo werden Stunde für Stunde mit der gemessenen Erzeugung verglichen
//   (Schatten je Sonnenstand, Streulicht bei trübem Wetter, Schnee). Einmal beim ersten Start, danach jede Nacht.
// - Treffsicherheit: Morgens wird je Quelle die erwartete Tagessumme festgehalten und später mit der echten Erzeugung verglichen.
import { localDate, dayStart, addDays } from './calc.js';
import { features, predict, fit, binOf, S } from './sun.js';

const H = 36e5, Q = 9e5;
const floorHour = t => Math.floor(t / H) * H;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const VARS = 'shortwave_radiation,direct_normal_irradiance,diffuse_radiation';

export function createOwnForecast(db, { tz, site, readPv, ready = () => true, fetchFn = fetch, base = 'https://api.open-meteo.com', histBase = 'https://historical-forecast-api.open-meteo.com', historyFrom, log = console, now = () => Date.now(), pause = 1500 }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wx(t INTEGER PRIMARY KEY, ghi REAL, dni REAL, dhi REAL, snow REAL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS forecast_own(t INTEGER PRIMARY KEY, w REAL NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS fc_day(date TEXT NOT NULL, src TEXT NOT NULL, kwh REAL NOT NULL, PRIMARY KEY(date, src)) WITHOUT ROWID;
  `);
  const get = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? null;
  const set = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
  let model = null; try { model = JSON.parse(get('own_model') || 'null'); } catch { model = null; }
  const st = { lastOk: Number(get('own_at') || 0), lastTry: 0, error: null, learning: null, learnTry: 0, blockedUntil: 0, corr: null, acc: null, accAt: 0 };
  let timer = null, version = 0, busy = null;
  const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' });
  const localHour = t => Number(hourFmt.format(t));
  const okSite = () => { const s = site(); return s && s.planes?.length && Number.isFinite(s.lat) ? s : null; };
  const locKey = s => `${s.lat.toFixed(3)},${s.lon.toFixed(3)}`;

  async function getJson(url) {
    const r = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => null);
    if (r.status === 429) { st.blockedUntil = now() + H; throw new Error('Open-Meteo: zu viele Abrufe, nächster Versuch in einer Stunde'); }
    if (!r.ok) throw new Error(`Open-Meteo: ${j?.reason || 'Fehler ' + r.status}`);
    return j;
  }
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  // ---------- Wetter-Archiv (frühere Vorhersagen) ----------
  // Stundenwerte gelten für die Stunde VOR dem Zeitstempel → gespeichert unter dem Stundenanfang.
  async function loadHistory() {
    const s = okSite(); if (!s) return 0;
    if (get('wx_loc') !== locKey(s)) { db.exec('DELETE FROM wx'); set('wx_loc', locKey(s)); }
    const last = db.prepare('SELECT MAX(t) t FROM wx').get()?.t;
    const end = addDays(localDate(now(), tz), -2); // Archiv hinkt etwa zwei Tage hinterher
    let from = last ? localDate(last + H, tz) : historyFrom();
    let added = 0;
    const up = db.prepare('INSERT INTO wx(t,ghi,dni,dhi,snow) VALUES(?,?,?,?,?) ON CONFLICT(t) DO UPDATE SET ghi=excluded.ghi, dni=excluded.dni, dhi=excluded.dhi, snow=excluded.snow');
    while (from <= end) {
      const to = [addDays(from, 91), end].sort()[0]; // Vierteljahres-Stücke: kleine Antworten, wenig Speicher
      const j = await getJson(`${histBase}/v1/forecast?latitude=${s.lat.toFixed(4)}&longitude=${s.lon.toFixed(4)}&start_date=${from}&end_date=${to}&hourly=${VARS},snow_depth&timeformat=unixtime&timezone=GMT`);
      const h = j?.hourly || {}, T = h.time || [];
      db.exec('BEGIN');
      try {
        for (let i = 0; i < T.length; i++) {
          const g = num(h.shortwave_radiation?.[i]), n = num(h.direct_normal_irradiance?.[i]), d = num(h.diffuse_radiation?.[i]);
          if (g == null || n == null || d == null) continue;
          up.run(T[i] * 1000 - H, g, n, d, num(h.snow_depth?.[i]) ?? 0); added++;
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      from = addDays(to, 1);
      if (from <= end) await sleep(pause);
    }
    return added;
  }

  // ---------- Lernen ----------
  async function learn() {
    const s = okSite(); if (!s) return null;
    st.learnTry = now();
    await loadHistory();
    const span = db.prepare('SELECT MIN(t) a, MAX(t) b, COUNT(*) n FROM wx').get();
    if (!span.n) throw new Error('Keine Wetterdaten aus dem Archiv');
    // In Monats-Stücken mit kurzer Pause: wenig Speicher, und der Server bleibt währenddessen erreichbar.
    const rows = new Float64Array(span.n * S), q = db.prepare('SELECT t, ghi, dni, dhi, snow FROM wx WHERE t>=? AND t<? ORDER BY t');
    const STEP = 31 * 24 * H; let n = 0;
    for (let a = span.a; a <= span.b; a += STEP) {
      const pv = await readPv(a, a + STEP); // Map Stunde → kW
      // Tage ohne jede Erzeugung (Ausfall, fehlende Messung) nicht mitlernen, außer bei Schnee.
      const dayKwh = new Map(); for (const [t, v] of pv) { const d = localDate(t, tz); dayKwh.set(d, (dayKwh.get(d) || 0) + Math.max(0, v)); }
      for (const w of q.all(a, a + STEP)) {
        const P = pv.get(w.t); if (P == null) continue;
        if (w.snow < 0.02 && (dayKwh.get(localDate(w.t, tz)) || 0) < 0.05) continue;
        const f = features(w.t, H, w, s), o = n * S;
        rows[o] = w.t; rows[o + 1] = f.D; rows[o + 2] = f.F; rows[o + 3] = f.bin; rows[o + 4] = w.snow; rows[o + 5] = Math.max(0, P); rows[o + 6] = f.cls; n++;
      }
      await new Promise(r => setImmediate(r));
    }
    const m = fit(rows.subarray(0, n * S), { dayOf: t => localDate(t, tz) });
    if (!m) throw new Error('Noch zu wenig gemeinsame Daten zum Lernen (mindestens etwa 20 Tage)');
    m.at = now(); m.from = span.a; m.planes = JSON.stringify(s.planes);
    model = m; set('own_model', JSON.stringify(m)); version++;
    return m;
  }

  // ---------- Vorhersage ----------
  async function fetchNow() {
    const s = okSite(); if (!s) return false;
    st.lastTry = now();
    const j = await getJson(`${base}/v1/forecast?latitude=${s.lat.toFixed(4)}&longitude=${s.lon.toFixed(4)}&minutely_15=${VARS}&hourly=snow_depth&forecast_days=3&timeformat=unixtime&timezone=GMT`);
    const q = j?.minutely_15 || {}, T = q.time || [], hs = j?.hourly || {};
    const snowAt = new Map((hs.time || []).map((t, i) => [t * 1000, num(hs.snow_depth?.[i]) ?? 0]));
    const m = model && model.planes === JSON.stringify(s.planes) ? model : null; // Dachflächen geändert: bis zum Neulernen Grundwerte
    const sum = new Map();
    for (let i = 0; i < T.length; i++) {
      const g = num(q.shortwave_radiation?.[i]), n = num(q.direct_normal_irradiance?.[i]), d = num(q.diffuse_radiation?.[i]);
      if (g == null || n == null || d == null) continue;
      const t = T[i] * 1000 - Q, f = features(t, Q, { ghi: g, dni: n, dhi: d }, s);
      const kw = predict(m, f, snowAt.get(floorHour(t)) ?? 0, Number(localDate(t, tz).slice(5, 7))), h = floorHour(t);
      sum.set(h, (sum.get(h) || 0) + kw * 1000 / 4); // vier Viertelstunden → Stundenmittel in W
    }
    if (!sum.size) throw new Error('Open-Meteo hat keine Werte geliefert');
    const at = now();
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM forecast_own WHERE t>=?').run(floorHour(at));
      const up = db.prepare('INSERT INTO forecast_own(t,w,at) VALUES(?,?,?) ON CONFLICT(t) DO UPDATE SET w=excluded.w, at=excluded.at');
      const keep = db.prepare('INSERT OR IGNORE INTO forecast_own(t,w,at) VALUES(?,?,?)'); // vergangene Stunden: frühere Vorhersage bleibt, fehlende ergänzen
      for (const [t, w] of sum) (t >= floorHour(at) ? up : keep).run(t, Math.round(w * 10) / 10, at);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    st.lastOk = at; st.error = null; set('own_at', String(at)); version++;
    return true;
  }

  // Morgens (ab 5 Uhr) je Quelle die erwartete Tagessumme festhalten, für den späteren Vergleich mit der echten Erzeugung.
  function snapshot(t = now()) {
    const hr = localHour(t); if (hr < 5 || hr >= 10) return; // nur eine echte Morgen-Prognose zählt (nicht erst am Abend festgehalten)
    const d = localDate(t, tz), a = dayStart(d, tz), b = dayStart(addDays(d, 1), tz);
    const ins = db.prepare('INSERT OR IGNORE INTO fc_day(date, src, kwh) VALUES(?,?,?)');
    const take = (table, src, minAt) => {
      const r = db.prepare(`SELECT COUNT(*) n, SUM(w) s, MAX(at) at FROM ${table} WHERE t>=? AND t<?`).get(a, b);
      if (r.n >= 6 && r.at >= minAt && ins.run(d, src, Math.round(r.s) / 1000).changes) st.accAt = 0;
    };
    if (model) take('forecast_own', 'own', a);
    take('forecast', 'fs', a);
  }

  // Korrektur im Laufe des Tages: liegt die Erzeugung bisher deutlich unter/über der Vorhersage, gilt das anteilig auch für den Rest.
  async function updateCorr(t = now()) {
    const d = localDate(t, tz), a = dayStart(d, tz), h = floorHour(t), b = dayStart(addDays(d, 1), tz);
    const rows = db.prepare('SELECT t, w FROM forecast_own WHERE t>=? AND t<?').all(a, b);
    let pred = 0, day = 0; for (const r of rows) { day += r.w / 1000; if (r.t < h) pred += r.w / 1000; }
    const pv = await readPv(a, h); let act = 0; for (const [k, v] of pv) if (k >= a && k < h) act += v;
    if (pred < 0.2 || day <= 0) { st.corr = { date: d, f: 1, act }; return; }
    const r = Math.max(0.1, Math.min(2, act / pred)), w = pred / (pred + 0.3 * day);
    st.corr = { date: d, f: Math.round((1 + w * (r - 1)) * 1000) / 1000, act, pred };
  }
  const corrFor = t => (st.corr && st.corr.date === localDate(t, tz) && t >= floorHour(now()) ? st.corr.f : 1);

  // Treffsicherheit der letzten 30 Tage je Quelle: mittlere Abweichung der Morgen-Prognose von der echten Tagessumme.
  async function accuracy() {
    if (st.acc && now() - st.accAt < 10 * 60e3) return st.acc;
    const today = localDate(now(), tz), first = addDays(today, -30);
    const rows = db.prepare('SELECT date, src, kwh FROM fc_day WHERE date>=? AND date<?').all(first, today);
    const out = { hist: [] };
    if (rows.length) {
      const pv = await readPv(dayStart(first, tz), dayStart(today, tz)), act = new Map();
      for (const [t, v] of pv) { const d = localDate(t, tz); act.set(d, (act.get(d) || 0) + v); }
      for (const src of ['own', 'fs']) {
        let e = 0, s = 0, n = 0;
        for (const r of rows) if (r.src === src && act.has(r.date)) { e += Math.abs(r.kwh - act.get(r.date)); s += act.get(r.date); n++; }
        if (n && s > 0) out[src] = { days: n, pct: Math.round(e / s * 1000) / 10 };
      }
      // Die letzten 7 Tage einzeln: Morgen-Prognose je Quelle und was wirklich kam.
      const by = new Map(); for (const r of rows) { const x = by.get(r.date) || { date: r.date }; x[r.src] = r.kwh; by.set(r.date, x); }
      out.hist = [...by.values()].filter(x => act.has(x.date)).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 7).map(x => ({ ...x, act: Math.round(act.get(x.date) * 1000) / 1000 }));
    }
    // Heute: Morgen-Prognose je Quelle (ändert sich danach nicht mehr), für die Tabelle in den Einstellungen.
    out.morning = {}; for (const r of db.prepare('SELECT src, kwh FROM fc_day WHERE date=?').all(today)) out.morning[r.src] = r.kwh;
    st.acc = out; st.accAt = now();
    return out;
  }

  // ---------- Zeitplan ----------
  // Lernen: einmal, sobald die Historie in SolarPilot fertig ist, danach jede Nacht ab 2 Uhr (bei Fehler frühestens nach 1 h neu).
  function learnDue(t = now()) {
    if (!okSite() || !ready() || t < st.blockedUntil || t - st.learnTry < H) return false;
    if (!model || !model.months || !model.bc || model.planes !== JSON.stringify(site().planes)) return true; // ohne Jahreszeit-Ausgleich (vor 0.11.1): neu lernen
    return localDate(model.at, tz) !== localDate(t, tz) && localHour(t) >= 2;
  }
  const fetchDue = (t = now()) => !!okSite() && t >= st.blockedUntil && t - st.lastOk >= H && t - st.lastTry >= 10 * 60e3;
  async function tick() {
    if (busy) return busy;
    busy = (async () => {
      try {
        if (learnDue()) { st.learning = true; try { await learn(); st.error = null; await fetchNow(); } finally { st.learning = false; } }
        else if (fetchDue()) await fetchNow();
      } catch (e) { st.error = e.message; log.warn?.('Eigene Prognose:', e.message); }
      try { snapshot(); await updateCorr(); } catch (e) { log.warn?.('Eigene Prognose:', e.message); }
    })().finally(() => { busy = null; });
    return busy;
  }
  function start() {
    setTimeout(tick, 30e3).unref?.();
    timer = setInterval(tick, 5 * 60e3); timer.unref?.();
  }
  const stop = () => clearInterval(timer);
  // Anlagendaten geändert: Zukunft verwerfen, gleich neu lernen bzw. abrufen.
  function siteChanged() { db.prepare('DELETE FROM forecast_own WHERE t>=?').run(floorHour(now())); st.lastOk = 0; st.lastTry = 0; st.learnTry = 0; version++; tick(); }

  // ---------- Lesen für die Ansichten ----------
  const has = () => !!model && !!db.prepare('SELECT 1 FROM forecast_own WHERE t>=? LIMIT 1').get(dayStart(localDate(now(), tz), tz));
  function forRange(start, stop, gran) {
    if (gran !== 'hour' && gran !== 'day') return null;
    const rows = db.prepare('SELECT t, w FROM forecast_own WHERE t>=? AND t<? ORDER BY t').all(start, stop);
    if (!rows.length) return null;
    const out = {};
    for (const r of rows) { const k = gran === 'hour' ? new Date(r.t).toISOString() : localDate(r.t, tz); out[k] = (out[k] || 0) + r.w * corrFor(r.t) / 1000; }
    for (const k in out) out[k] = Math.round(out[k] * 1000) / 1000;
    return out;
  }
  function days() {
    const today = localDate(now(), tz), res = [];
    for (let i = 0; i < 3; i++) {
      const d = addDays(today, i), a = dayStart(d, tz), b = dayStart(addDays(d, 1), tz);
      const rows = db.prepare('SELECT t, w FROM forecast_own WHERE t>=? AND t<?').all(a, b);
      if (!rows.length) continue;
      // Heute: bisher wirklich erzeugt + Vorhersage für die restlichen Stunden (sonst stünde abends u. U. weniger da als schon erzeugt).
      const c = i === 0 && st.corr?.date === d && st.corr.act != null ? st.corr : null, h = floorHour(now());
      const kwh = rows.reduce((x, r) => x + (c && r.t < h ? 0 : r.w * corrFor(r.t) / 1000), c ? c.act : 0);
      const live = Math.round(kwh * 1000) / 1000;
      // Heute bleibt die Morgen-Prognose stehen (Nutzerwunsch 17.12.); die tagesaktuelle Hochrechnung steht separat als `live`.
      const fixed = i === 0 ? db.prepare("SELECT kwh FROM fc_day WHERE date=? AND src='own'").get(d)?.kwh : null;
      res.push(fixed != null ? { date: d, kwh: fixed, live } : { date: d, kwh: live });
    }
    return res;
  }
  function info() {
    return {
      active: has(), lastOk: st.lastOk || null, error: st.error, learning: !!st.learning, days: days(), corr: st.corr?.f ?? 1,
      model: model ? { at: model.at, days: model.days, err: model.err, snow: model.snow, month: Number(localDate(now(), tz).slice(5, 7)), mf: model.months?.[Number(localDate(now(), tz).slice(5, 7))] ?? null, mbias: model.mbias?.[Number(localDate(now(), tz).slice(5, 7))] ?? null, shade: Object.entries(model.bins).filter(([k, v]) => k >= 72 && v < 0.7 * model.a).length } : null,
    };
  }
  return { start, stop, tick, learn, fetchNow, loadHistory, snapshot, updateCorr, accuracy, siteChanged, forRange, days, info, has, get model() { return model; }, get version() { return version; }, binOf };
}
