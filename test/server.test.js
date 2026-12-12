import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';

const cfg = loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), 'sp-')), ADMIN_PASSWORD: 'geheim', INFLUX_TOKEN: 'x', PUBLIC_VIEW: '0' });
const t = Date.UTC(2026, 11, 12, 10);
const fakeHours = async (_c, pairs, _s, _e, onRow) => { for (const p of pairs) onRow(t, `${p.m}/${p.f}`, p.m === 'house' ? 2000 : p.f === 'import_power' ? 1000 : 500); };
const { server, store } = createApp(cfg, { fetchHours: fakeHours, fetchLast: async () => [], fetchSchema: async () => ({}), fetchPlugs: async () => [{ measurement: 'shelly_x', name: 'Test' }] });
await store.syncAll();
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const J = { 'Content-Type': 'application/json' };
test.after(() => server.close());

test('ohne Login 401, falsches Passwort 401', async () => {
  assert.equal((await fetch(base + '/api/range')).status, 401);
  assert.equal((await fetch(base + '/api/login', { method: 'POST', headers: J, body: '{"password":"nein"}' })).status, 401);
});
test('Login, Preise setzen, Tagesauswertung', async () => {
  const l = await fetch(base + '/api/login', { method: 'POST', headers: J, body: '{"password":"geheim"}' });
  assert.equal(l.status, 200);
  const cookie = l.headers.get('set-cookie').split(';')[0];
  const H = { ...J, cookie };
  const bad = await fetch(base + '/api/prices', { method: 'PUT', headers: H, body: '[{"valid_from":"x"}]' });
  assert.equal(bad.status, 400);
  const ok = await fetch(base + '/api/prices', { method: 'PUT', headers: H, body: JSON.stringify([{ valid_from: '2022-01-01', buy_ct: 40, base_eur_month: 12 }]) });
  assert.equal(ok.status, 200);
  assert.equal((await fetch(base + '/api/settings', { method: 'PUT', headers: H, body: '{"feed_ct":-1,"invest_eur":null}' })).status, 400);
  assert.equal((await fetch(base + '/api/settings', { method: 'PUT', headers: H, body: '{"feed_ct":8,"invest_eur":15000}' })).status, 200);
  const r = await (await fetch(base + '/api/range?range=day&date=2026-12-12', { headers: H })).json();
  assert.equal(r.gran, 'hour');
  assert.equal(r.buckets.length, 1);
  assert.equal(r.totals.house, 2);
  assert.ok(Math.abs(r.totals.cost.gridCost - 0.4) < 1e-9);
  assert.ok(Math.abs(r.totals.cost.feedRevenue - 0.04) < 1e-9); // 0,5 kWh * 8 ct
});
test('Statische Seite und Pfadschutz', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/..%2Fpackage.json')).status, 404);
});

test('Öffentliche Ansicht (Standard): Lesen ohne Login, Schreiben und Schema nur mit Login', async () => {
  const c = loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), 'sp-')), ADMIN_PASSWORD: 'x', INFLUX_TOKEN: 'x' });
  const { server: s2, store: st2 } = createApp(c, { fetchHours: fakeHours, fetchLast: async () => [], fetchSchema: async () => ({}) });
  await st2.syncAll();
  await new Promise(r => s2.listen(0, r));
  const b = `http://127.0.0.1:${s2.address().port}`;
  assert.equal((await fetch(b + '/api/range?range=day')).status, 200);
  assert.equal((await fetch(b + '/api/live')).status, 200);
  assert.equal((await fetch(b + '/api/prices', { method: 'PUT', headers: J, body: '[]' })).status, 401);
  assert.equal((await fetch(b + '/api/schema', { headers: J })).status, 401);
  s2.close();
});

test('ETag: unveränderte Datei liefert 304', async () => {
  const r = await fetch(base + '/app.js');
  const etag = r.headers.get('etag');
  assert.ok(etag);
  assert.equal((await fetch(base + '/app.js', { headers: { 'If-None-Match': etag } })).status, 304);
});
test('Rekorde-Endpunkt antwortet', async () => {
  const l = await fetch(base + '/api/login', { method: 'POST', headers: J, body: '{"password":"geheim"}' });
  const r = await fetch(base + '/api/records', { headers: { cookie: l.headers.get('set-cookie').split(';')[0] } });
  assert.equal(r.status, 200);
  assert.ok('day' in await r.json());
});

test('Steckdosen-Erkennung nur für Admin', async () => {
  assert.equal((await fetch(base + '/api/discover')).status, 401);
  const l = await fetch(base + '/api/login', { method: 'POST', headers: J, body: '{"password":"geheim"}' });
  const r = await (await fetch(base + '/api/discover', { headers: { cookie: l.headers.get('set-cookie').split(';')[0] } })).json();
  assert.equal(r[0].measurement, 'shelly_x');
});
