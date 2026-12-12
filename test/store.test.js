import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createStore } from '../src/store.js';
import { buildBuckets, rollupMonths, rangeFor, dayStart } from '../src/calc.js';

const tz = 'Europe/Berlin', H = 36e5;
// Fake: je Messreihe und Stunde 1000 W
const fake = calls => async (_c, pairs, s, e, onRow) => {
  calls.push([s, e, pairs.length]);
  for (let t = Date.parse(s); t < Math.min(Date.parse(e), Date.now()); t += H) for (const p of pairs) onRow(t, `${p.m}/${p.f}`, 1000);
};

test('Historie wird rückwärts in Stücken geladen, neue Messreihen holen auf, alte werden entfernt', async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'sp-'))), calls = [];
  const start = Date.now() - 20 * 24 * H;
  const st = createStore(db, { ic: {}, fetchHours: fake(calls), historyStart: start });
  st.setWanted([{ m: 'house', f: 'power' }]);
  assert.equal(st.status().ready, false);
  await st.syncAll();
  assert.equal(st.status().ready, true);
  assert.ok(calls.length >= 4, 'mehrere kleine Abfragen statt einer großen');
  assert.ok(calls.every(([s, e]) => Date.parse(e) - Date.parse(s) <= 7 * 24 * H + 1));
  st.setWanted([{ m: 'house', f: 'power' }, { m: 'neu', f: 'power' }]);
  assert.equal(st.status().ready, false);
  await st.syncAll();
  assert.equal(st.status().ready, true);
  let n = 0; await st.readHours({ 'neu/power': 'c1' }, start, Date.now() + H, h => { n++; assert.equal(h.v.c1, 1); });
  assert.ok(n >= 20 * 24 - 2);
  st.setWanted([{ m: 'neu', f: 'power' }]);
  assert.equal(db.prepare("SELECT count(*) c FROM series WHERE key='house/power'").get().c, 0);
});

test('Monate aus Tageswerten = Monate direkt gerechnet', () => {
  const prices = [{ valid_from: '2022-01-01', buy_ct: 40, base_eur_month: 12, feed_ct: 8 }], consumers = [{ id: 1 }];
  const hours = [];
  for (let t = Date.UTC(2025, 0, 30); t < Date.UTC(2025, 2, 2); t += H) hours.push({ t, v: { house: 2, import: 1, export: 0.5, pv: 1.5, soc: 50, c1: 0.3 } });
  const m = buildBuckets(hours, { prices, consumers, tz, gran: 'month' }).buckets;
  const r = rollupMonths(buildBuckets(hours, { prices, consumers, tz, gran: 'day' }).buckets);
  assert.equal(r.length, m.length);
  r.forEach((x, i) => {
    assert.equal(x.key, m[i].key); assert.equal(x.hours, m[i].hours);
    assert.ok(Math.abs(x.house - m[i].house) < 1e-9); assert.ok(Math.abs(x.cost.saving - m[i].cost.saving) < 1e-9);
    assert.ok(Math.abs(x.cost.cons[1] - m[i].cost.cons[1]) < 1e-9); assert.ok(Math.abs(x.soc - 50) < 1e-9);
  });
});

test('Eigener Zeitraum wählt passende Auflösung', () => {
  assert.equal(rangeFor('custom', '2025-01-01', tz, '2025-01-02').gran, 'hour');
  assert.equal(rangeFor('custom', '2025-01-01', tz, '2025-03-01').gran, 'day');
  assert.equal(rangeFor('custom', '2023-01-01', tz, '2025-03-01').gran, 'month');
  const r = rangeFor('custom', '2025-01-01', tz, '2025-01-31');
  assert.equal(r.to, '2025-02-01'); assert.equal(r.start, dayStart('2025-01-01', tz));
});
