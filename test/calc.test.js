import test from 'node:test';
import assert from 'node:assert/strict';
import { dayStart, rangeFor, priceAt, buildBuckets, addDays } from '../src/calc.js';
import { parseCsv } from '../src/influx.js';

const tz = 'Europe/Berlin';
test('dayStart: Winter und Sommer', () => {
  assert.equal(new Date(dayStart('2026-12-12', tz)).toISOString(), '2026-12-11T23:00:00.000Z');
  assert.equal(new Date(dayStart('2026-07-01', tz)).toISOString(), '2026-06-30T22:00:00.000Z');
});
test('rangeFor: Woche beginnt Montag, Sommerzeitumstellung ist 23 Stunden', () => {
  assert.equal(rangeFor('week', '2026-12-12', tz).from, '2026-12-07');
  const d = rangeFor('day', '2026-03-29', tz);
  assert.equal((d.stop - d.start) / 36e5, 23);
});
test('addDays', () => assert.equal(addDays('2026-12-31', 1), '2027-01-01'));
test('priceAt nimmt den zuletzt gültigen Preis', () => {
  const p = [{ valid_from: '2022-01-01', buy_ct: 30 }, { valid_from: '2024-01-01', buy_ct: 36 }];
  assert.equal(priceAt(p, '2023-12-31').buy_ct, 30);
  assert.equal(priceAt(p, '2024-01-01').buy_ct, 36);
  assert.equal(priceAt(p, '2021-12-31'), null);
});
test('Kosten: Netzanteil wird anteilig auf Verbraucher verteilt', () => {
  const prices = [{ valid_from: '2022-01-01', buy_ct: 40, base_eur_month: 12, feed_ct: 8 }];
  const consumers = [{ id: 1 }];
  const t = Date.UTC(2026, 11, 12, 10);
  const { buckets, totals } = buildBuckets([{ t, v: { house: 2, import: 1, export: 0, pv: 1, c1: 0.5 } }], { prices, consumers, tz, gran: 'day' });
  // Netzanteil 50 %: Verbraucher 0,5 kWh * 0,5 * 0,40 EUR = 0,10 EUR; Rest 1,5*0,5*0,4 = 0,30
  assert.ok(Math.abs(buckets[0].cost.cons[1] - 0.10) < 1e-9);
  assert.ok(Math.abs(buckets[0].cost.cons.rest - 0.30) < 1e-9);
  assert.ok(Math.abs(totals.cost.gridCost - 0.40) < 1e-9);
  assert.ok(Math.abs(totals.cost.saving - 0.40) < 1e-9);
});
test('Ohne gültigen Preis keine Kosten, aber Hinweis', () => {
  const t = Date.UTC(2021, 0, 1, 10);
  const { totals } = buildBuckets([{ t, v: { house: 1, import: 1 } }], { prices: [{ valid_from: '2022-01-01', buy_ct: 1, base_eur_month: 0, feed_ct: 0 }], consumers: [], tz, gran: 'day' });
  assert.equal(totals.cost, null);
  assert.equal(totals.unpricedHours, 1);
});
test('Influx-CSV wird geparst', () => {
  const csv = '#datatype,string,long\r\n,result,table,_time,_field,_value\r\n,_result,0,2026-12-12T10:00:00Z,a,"5"\r\n\r\n';
  assert.deepEqual(parseCsv(csv), [{ result: '_result', table: '0', _time: '2026-12-12T10:00:00Z', _field: 'a', _value: '5' }]);
});
