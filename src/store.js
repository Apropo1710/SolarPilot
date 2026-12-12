// Stundenwerte aus der InfluxDB werden einmal geholt und in SQLite gespeichert.
// Die Ansichten lesen nur noch hier, statt jedes Mal die InfluxDB über Jahre abzufragen.
// Historie wird rückwärts in Wochen-Stücken nachgeladen (zuerst die jüngsten Daten), danach nur noch die letzten Stunden.
const H = 36e5, WEEK = 7 * 24 * H, SLICE = 31 * 24 * H;
const floorHour = t => Math.floor(t / H) * H;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function createStore(db, { ic, fetchHours, historyStart, log = console }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS series(id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, synced_from INTEGER);
    CREATE TABLE IF NOT EXISTS hours(t INTEGER NOT NULL, series INTEGER NOT NULL, v REAL NOT NULL, PRIMARY KEY(t, series)) WITHOUT ROWID;
  `);
  let version = 0, syncedTo = Number(db.prepare("SELECT value FROM settings WHERE key='synced_to'").get()?.value ?? 0);
  let wanted = []; // [{m,f}] die gerade gebraucht werden
  let running = false, stopped = false, lastLong = 0, timer = null, wake = null;
  const listeners = [];

  const tx = fn => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const allSeries = () => db.prepare('SELECT id, key, synced_from FROM series').all();
  const active = () => { const want = new Set(wanted.map(p => `${p.m}/${p.f}`)); return allSeries().filter(s => want.has(s.key)); };

  function setWanted(pairs) {
    wanted = pairs;
    const have = new Set(allSeries().map(s => s.key));
    const ins = db.prepare('INSERT INTO series(key, synced_from) VALUES(?, NULL)');
    tx(() => { for (const p of pairs) { const k = `${p.m}/${p.f}`; if (!have.has(k)) { ins.run(k); have.add(k); } } });
    // Nicht mehr gebrauchte Messreihen entfernen (keine Altlasten in der Datei).
    const want = new Set(pairs.map(p => `${p.m}/${p.f}`));
    const gone = allSeries().filter(s => !want.has(s.key));
    if (gone.length) tx(() => { for (const s of gone) { db.prepare('DELETE FROM hours WHERE series=?').run(s.id); db.prepare('DELETE FROM series WHERE id=?').run(s.id); } });
    if (wake) wake();
  }

  // Holt [start, stop) für die angegebenen Messreihen und schreibt sie in einem Rutsch.
  async function pull(series, start, stop) {
    if (!series.length || stop <= start) return 0;
    const idOf = Object.fromEntries(series.map(s => [s.key, s.id]));
    const pairs = series.map(s => { const i = s.key.indexOf('/'); return { m: s.key.slice(0, i), f: s.key.slice(i + 1) }; });
    const rows = []; // flach: t, id, v
    await fetchHours(ic, pairs, new Date(start).toISOString(), new Date(stop).toISOString(), (t, k, v) => {
      const id = idOf[k]; if (id == null || !Number.isFinite(t) || !Number.isFinite(v)) return;
      rows.push(t, id, v);
    });
    const up = db.prepare('INSERT INTO hours(t, series, v) VALUES(?,?,?) ON CONFLICT(t, series) DO UPDATE SET v=excluded.v');
    tx(() => { for (let i = 0; i < rows.length; i += 3) up.run(rows[i], rows[i + 1], rows[i + 2]); });
    return rows.length / 3;
  }

  // Jüngste Stunden: alle paar Minuten die letzten 6 h, stündlich die letzten 48 h (falls Werte verspätet eintreffen).
  // Nach einer Pause (NAS aus) wird die Lücke in Wochen-Stücken aufgeholt.
  async function syncRecent(now = Date.now()) {
    const act = active(); if (!act.length) return;
    const long = now - lastLong > H;
    let start = floorHour(now) - (long ? 48 : 6) * H;
    if (syncedTo) start = Math.min(start, floorHour(syncedTo) - 6 * H);
    start = Math.max(start, historyStart);
    const stop = Math.min(start + WEEK, now + H);
    await pull(act, start, stop);
    tx(() => {
      for (const s of act) if (s.synced_from == null || s.synced_from > start) db.prepare('UPDATE series SET synced_from=? WHERE id=? AND (synced_from IS NULL OR synced_from>?)').run(start, s.id, start);
      syncedTo = Math.min(stop, now);
      db.prepare("INSERT INTO settings(key,value) VALUES('synced_to',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(syncedTo));
    });
    if (long && stop >= now) lastLong = now;
    version++;
    return stop < now; // true = noch Lücke offen
  }

  // Ein Stück Historie: die Gruppe mit dem jüngsten Anfang zuerst (neue Verbraucher holen so schnell auf).
  async function backfillStep() {
    const todo = active().filter(s => s.synced_from != null && s.synced_from > historyStart);
    if (!todo.length) return false;
    const edge = Math.max(...todo.map(s => s.synced_from));
    const group = todo.filter(s => s.synced_from === edge);
    const start = Math.max(historyStart, edge - WEEK);
    await pull(group, start, edge);
    tx(() => { for (const s of group) db.prepare('UPDATE series SET synced_from=? WHERE id=?').run(start, s.id); });
    version++;
    return true;
  }

  function status(now = Date.now()) {
    const act = active();
    if (!act.length) return { ready: true, progress: 1, from: historyStart };
    const from = Math.max(...act.map(s => s.synced_from ?? now));
    return { ready: from <= historyStart, progress: Math.max(0, Math.min(1, (now - from) / (now - historyStart))), from };
  }

  // Einmal komplett (für Tests und den ersten Start ohne Wartezeit).
  async function syncAll() {
    while (await syncRecent()) { /* Lücke aufholen */ }
    while (await backfillStep()) { /* Historie */ }
    for (const f of listeners) f();
  }

  // Hintergrund-Schleife: immer nur eine Abfrage gleichzeitig, kleine Pausen schonen InfluxDB und NAS.
  async function loop() {
    running = true;
    let lastRecent = 0;
    while (!stopped) {
      try {
        let worked = false;
        if (Date.now() - lastRecent > 5 * 60e3 || active().some(s => s.synced_from == null)) { const gap = await syncRecent(); lastRecent = gap ? 0 : Date.now(); worked = true; }
        else if (await backfillStep()) worked = true;
        if (worked) for (const f of listeners) f();
        if (worked && status().ready === false) { await sleep(300); continue; }
      } catch (e) { log.warn('Sync:', e.message); await sleep(30e3); }
      await new Promise(r => { wake = r; timer = setTimeout(r, 60e3); });
      clearTimeout(timer); wake = null;
    }
    running = false;
  }

  // Liest Stunden zeitlich sortiert und gibt je Stunde {t, v:{name: kWh}} an onHour weiter.
  // In Monats-Stücken mit kurzer Pause dazwischen: der Server bleibt währenddessen für andere Anfragen erreichbar.
  async function readHours(nameOf, start, stop, onHour) {
    const ids = [], names = {};
    for (const s of allSeries()) if (nameOf[s.key]) { ids.push(s.id); names[s.id] = nameOf[s.key]; }
    if (!ids.length) return;
    const st = db.prepare(`SELECT t, series, v FROM hours WHERE t >= ? AND t < ? AND series IN (${ids.map(() => '?').join(',')}) ORDER BY t`);
    const arrays = typeof st.setReturnArrays === 'function';
    if (arrays) st.setReturnArrays(true);
    let cur = null;
    for (let a = start; a < stop; a += SLICE) {
      const rows = st.all(a, Math.min(stop, a + SLICE), ...ids);
      for (const r of rows) {
        const t = arrays ? r[0] : r.t, n = names[arrays ? r[1] : r.series], v = arrays ? r[2] : r.v;
        if (!cur || cur.t !== t) { if (cur) onHour(cur); cur = { t, v: {} }; }
        cur.v[n] = n === 'soc' ? v : v / 1000; // W -> kW, entspricht kWh pro Stunde
      }
      await new Promise(r => setImmediate(r));
    }
    if (cur) onHour(cur);
  }

  return {
    setWanted, syncRecent, backfillStep, syncAll, status, readHours,
    get version() { return version; },
    onChange: f => listeners.push(f),
    start() { if (!running) loop(); },
    stop() { stopped = true; if (wake) wake(); },
    kick() { if (wake) wake(); },
  };
}
