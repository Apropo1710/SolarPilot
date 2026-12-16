import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { sunPos, features, fit, predict, binOf, S } from '../src/sun.js';
import { createOwnForecast } from '../src/ownfc.js';
import { localDate } from '../src/calc.js';

const H = 36e5, TZ = 'Europe/Berlin';
test('Sonnenstand: Mittag im Sommer hoch im Süden, nachts unter dem Horizont, Ost morgens', () => {
  const noon = sunPos(Date.UTC(2026, 5, 21, 11, 10), 52.5, 13.4);
  assert.ok(Math.abs(noon.el - 61) < 1.5, 'Höhe ' + noon.el);
  assert.ok(Math.abs(noon.az) < 5, 'Richtung ' + noon.az);
  assert.ok(sunPos(Date.UTC(2026, 5, 21, 23), 52.5, 13.4).el < 0);
  const morning = sunPos(Date.UTC(2026, 5, 21, 4), 52.5, 13.4);
  assert.ok(morning.az < -90 && morning.el > 0 && morning.el < 20, JSON.stringify(morning));
  const winter = sunPos(Date.UTC(2026, 11, 21, 11), 52.5, 13.4);
  assert.ok(Math.abs(winter.el - 14) < 1.5, 'Winter ' + winter.el);
});

// Nachgebaute Welt: Wetter mit Wolken, Anlage mit Schatten bei tiefer Sonne im Osten und Schnee im Januar.
const site = { lat: 51.2, lon: 7.4, planes: [{ dec: 30, az: -90, kwp: 4 }, { dec: 30, az: 90, kwp: 4 }] };
const rnd = s => { const x = Math.sin(s * 12.9898) * 43758.5453; return x - Math.floor(x); };
function weather(t, dur = H) {
  const s = sunPos(t + dur / 2, site.lat, site.lon), se = Math.max(0, Math.sin(s.el * Math.PI / 180));
  const c = rnd(Math.floor(t / (6 * H))); // Wolken wechseln alle 6 h
  const dni = se > 0.02 ? 850 * Math.exp(-0.12 / se) * (1 - c) : 0, dhi = (80 + 250 * c) * se;
  return { ghi: dni * se + dhi, dni, dhi, snow: new Date(t).getUTCMonth() === 0 && new Date(t).getUTCDate() < 10 ? 0.1 : 0 };
}
const shaded = (el, az) => el < 15 && az < -40;
function truth(t) {
  const w = weather(t), f = features(t, H, w, site);
  const dark = [10, 11, 0, 1].includes(new Date(t).getUTCMonth()) && rnd(Math.floor(t / (6 * H))) > 0.7; // trüber Wintertag: dunkler als vorhergesagt
  let p = (shaded(f.el, f.az) ? 0.2 : 0.85) * f.D + (dark ? 0.4 : 0.9) * f.F;
  if (w.snow) p *= 0.1;
  if (new Date(t).getUTCMonth() === 11) p *= 0.6; // Dezember: Dunst/Hochnebel, den die Vorhersage nicht kennt
  return Math.min(p, 4);
}

test('Lernen: Schatten, Streulicht, Schnee und Obergrenze werden erkannt', () => {
  const rows = [];
  for (let t = Date.UTC(2025, 0, 1); t < Date.UTC(2026, 0, 1); t += H) {
    const w = weather(t), f = features(t, H, w, site);
    if (f.D + f.F < 0.001 && f.el < -5) continue;
    rows.push(t, f.D, f.F, f.bin, w.snow, truth(t) * (1 + 0.1 * (rnd(t / H) - 0.5)), f.cls);
  }
  const m = fit(Float64Array.from(rows), { dayOf: t => localDate(t, TZ) });
  assert.ok(Math.abs(m.a - 0.85) < 0.12, 'a ' + m.a);
  assert.ok(m.bc[2 * 5 + 1] > 0.8 && m.bc[2 * 5 + 1] < 1, 'Streulicht Sommer trüb ' + m.bc[11]);
  assert.ok(m.bc[0 * 5 + 1] < 0.6, 'Streulicht Winter trüb ' + m.bc[1]);
  assert.ok(m.snow < 0.2, 'Schnee ' + m.snow);
  assert.ok(m.pmax >= 4 && m.pmax < 4.6, 'Obergrenze ' + m.pmax);
  const sh = m.bins[binOf(7, -100)], free = m.bins[binOf(40, 0)];
  assert.ok(sh < 0.45, 'Schatten erkannt: ' + sh);
  assert.ok(Math.abs(free - 0.85) < 0.1, 'frei: ' + free);
  assert.ok(m.err < 6, 'Rückblick-Abweichung ' + m.err);
  assert.ok(m.mbias[12] != null && m.months[12] < 0.95, `Dezember-Ausgleich ${m.months[12]}`);
  assert.ok(Math.abs(m.months[6] - 1) < 0.08, 'Juni ' + m.months[6]);
  let pq = 0, pp = 0; // Dezember insgesamt: Rechnung trifft die Wirklichkeit
  const fo = i => ({ D: rows[i + 1], F: rows[i + 2], bin: rows[i + 3], cls: rows[i + 6] });
  for (let i = 0; i < rows.length; i += S) if (new Date(rows[i]).getUTCMonth() === 11) { pq += predict(m, fo(i), rows[i + 4], 12); pp += rows[i + 5]; }
  assert.ok(Math.abs(pq / pp - 1) < 0.05, 'Dezember ' + pq / pp);
  // Trübe Wintertage einzeln: Rechnung liegt nahe an der Wirklichkeit (vorher mit einem Streulicht-Wert fürs ganze Jahr deutlich zu hoch)
  const day = new Map();
  for (let i = 0; i < rows.length; i += S) { const d = localDate(rows[i], TZ); if (!['01', '02', '11'].includes(d.slice(5, 7)) || rows[i + 4]) continue; const x = day.get(d) || [0, 0]; x[0] += predict(m, fo(i), 0, Number(d.slice(5, 7))); x[1] += rows[i + 5]; day.set(d, x); }
  const dk = [...day.values()].filter(x => x[0] > 0 && x[1] / x[0] < 0.75);
  let e = 0, sa = 0; for (const x of day.values()) { e += Math.abs(x[0] - x[1]); sa += x[1]; }
  assert.ok(e / sa < 0.12, 'Wintertage Abweichung ' + e / sa + ', davon stark zu hoch: ' + dk.length);
  assert.equal(predict(m, { D: 100, F: 0, bin: binOf(40, 0), cls: 14 }), m.pmax);
  assert.equal(fit(new Float64Array(60)), null, 'zu wenig Daten');
});

test('Eigene Prognose: Archiv laden, lernen, Vorhersage in Viertelstunden, Korrektur im Tagesverlauf, Treffsicherheit', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE forecast(t INTEGER PRIMARY KEY, w REAL NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID');
  let now = Date.UTC(2026, 1, 10, 12, 5); // 10.2.2026, 13:05 Ortszeit
  const pv = new Map();
  for (let t = Date.UTC(2025, 3, 1); t < now - H; t += H) pv.set(t, truth(t) * (t >= Date.UTC(2026, 1, 9, 23) ? 0.3 : 1)); // heute nur 30 % (Hochnebel)
  const calls = [];
  const day = s => Date.parse(s + 'T00:00:00Z');
  const fetchFn = async url => {
    calls.push(url);
    const u = new URL(url), J = body => ({ ok: true, status: 200, json: async () => body, headers: { get: () => null } });
    if (u.host.startsWith('historical')) {
      const time = [], g = [], n = [], d = [], sn = [];
      for (let t = day(u.searchParams.get('start_date')); t < day(u.searchParams.get('end_date')) + 24 * H; t += H) {
        const w = weather(t); time.push((t + H) / 1000); g.push(w.ghi); n.push(w.dni); d.push(w.dhi); sn.push(w.snow);
      }
      return J({ hourly: { time, shortwave_radiation: g, direct_normal_irradiance: n, diffuse_radiation: d, snow_depth: sn } });
    }
    assert.match(url, /minutely_15=shortwave_radiation,direct_normal_irradiance,diffuse_radiation/);
    const time = [], g = [], n = [], d = [], ht = [], hs = [];
    const t0 = Math.floor(now / 864e5) * 864e5;
    for (let t = t0; t < t0 + 3 * 864e5; t += 9e5) { const w = weather(t, 9e5); time.push((t + 9e5) / 1000); g.push(w.ghi); n.push(w.dni); d.push(w.dhi); }
    for (let t = t0; t < t0 + 3 * 864e5; t += H) { ht.push(t / 1000); hs.push(0); }
    return J({ minutely_15: { time, shortwave_radiation: g, direct_normal_irradiance: n, diffuse_radiation: d }, hourly: { time: ht, snow_depth: hs } });
  };
  const readPv = async (a, b) => { const m = new Map(); for (const [t, v] of pv) if (t >= a && t < b) m.set(t, v); return m; };
  db.prepare("INSERT INTO settings VALUES('fc_site',?)").run(JSON.stringify(site));
  const own = createOwnForecast(db, { tz: TZ, site: () => JSON.parse(db.prepare("SELECT value FROM settings WHERE key='fc_site'").get().value), readPv, fetchFn, historyFrom: () => '2025-04-01', now: () => now, pause: 0, log: { warn() {} } });

  assert.equal(own.has(), false);
  await own.tick();
  const hist = calls.filter(u => u.includes('historical'));
  assert.equal(hist.length, 4, 'Vierteljahres-Stücke');
  assert.match(hist[0], /start_date=2025-04-01&end_date=2025-07-01/);
  assert.match(hist.at(-1), /end_date=2026-02-08/);
  const i = own.info();
  assert.ok(i.model && i.model.days > 250, JSON.stringify(i.model));
  assert.ok(i.model.err < 5, 'Rückblick ' + i.model.err);
  assert.ok(i.model.shade > 0, 'Schatten-Sonnenstände');
  assert.equal(own.has(), true);
  // Vorhersage morgen entspricht der nachgebauten Wirklichkeit
  const tom = '2026-02-11', fr = own.forRange(Date.parse(tom + 'T00:00:00+01:00'), Date.parse(tom + 'T00:00:00+01:00') + 864e5, 'day');
  let real = 0; for (let t = Date.parse(tom + 'T00:00:00+01:00'); t < Date.parse(tom + 'T00:00:00+01:00') + 864e5; t += H) real += truth(t);
  assert.ok(Math.abs(fr[tom] - real) / real < 0.1, `morgen ${fr[tom]} statt ${real}`);
  // Korrektur: bisher nur 30 % → Rest des Tages wird gesenkt, vergangene Stunden bleiben
  assert.ok(i.corr < 0.9 && i.corr > 0.2, 'Korrektur ' + i.corr);
  // Heute erwartet = bisher erzeugt + Rest des Tages
  let soFar = 0; for (const [t, v] of pv) if (t >= Date.UTC(2026, 1, 9, 23) && t < Date.UTC(2026, 1, 10, 12)) soFar += v;
  const rest = own.forRange(Date.UTC(2026, 1, 10, 12), Date.UTC(2026, 1, 10, 23), 'day')['2026-02-10'];
  assert.ok(Math.abs(i.days[0].kwh - (soFar + rest)) < 0.01, `heute ${i.days[0].kwh} statt ${soFar + rest}`);
  // Nachts kein neues Lernen am selben Tag, kein Abruf vor Ablauf einer Stunde
  const n = calls.length; await own.tick(); assert.equal(calls.length, n);
  now += H + 60e3; await own.tick(); assert.equal(calls.length, n + 1, 'stündlicher Abruf ohne Archiv');
  // Nächster Tag ab 2 Uhr: Archiv nur ergänzen, neu lernen
  now = Date.UTC(2026, 1, 11, 2, 0); await own.tick();
  const h2 = calls.slice(n + 1).filter(u => u.includes('historical'));
  assert.equal(h2.length, 1); assert.match(h2[0], /start_date=2026-02-09&end_date=2026-02-09/);
  // Treffsicherheit: Morgen-Prognosen werden festgehalten und mit der echten Erzeugung verglichen
  assert.equal(db.prepare("SELECT kwh FROM fc_day WHERE date='2026-02-10'").get(), undefined, 'mittags wird keine Morgen-Prognose mehr festgehalten');
  db.exec('DELETE FROM fc_day');
  db.prepare("INSERT INTO fc_day VALUES('2026-02-01','own',5),('2026-02-01','fs',8)").run();
  now = Date.UTC(2026, 1, 11, 8, 0);
  let act = 0; for (const [t, v] of pv) if (localDate(t, TZ) === '2026-02-01') act += v;
  const acc = await own.accuracy();
  assert.equal(acc.own.days, 1); assert.ok(Math.abs(acc.own.pct - Math.round(Math.abs(5 - act) / act * 1000) / 10) < 0.11);
  assert.ok(acc.fs.pct > 0);
  assert.deepEqual(acc.hist, [{ date: '2026-02-01', own: 5, fs: 8, act: Math.round(act * 1000) / 1000 }]);
  own.snapshot(); assert.ok(db.prepare("SELECT kwh FROM fc_day WHERE date='2026-02-11' AND src='own'").get());
  assert.ok((await own.accuracy()).morning.own > 0, 'Morgen-Prognose von heute');
  // Neue Dachflächen: neu lernen
  db.prepare("UPDATE settings SET value=? WHERE key='fc_site'").run(JSON.stringify({ ...site, planes: [site.planes[0]] }));
  const c3 = calls.length; own.siteChanged(); await own.tick();
  assert.ok(calls.length > c3); assert.equal(own.model.planes, JSON.stringify([site.planes[0]]));
});
