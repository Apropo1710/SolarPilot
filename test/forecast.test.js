import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wattsToHours, validSite, parseStamp } from '../src/forecast.js';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';

const iso = t => new Date(t).toISOString().replace('.000Z', '+00:00');
test('Zeitstempel und Stundenmittel aus Momentanwerten', () => {
  assert.equal(parseStamp('1700000000'), 1700000000000);
  assert.equal(parseStamp('2026-12-12T08:00:00+01:00'), Date.UTC(2026, 11, 12, 7));
  const h = Date.UTC(2026, 5, 1, 4);
  // 4:00 0 W, 5:00 1000 W, 6:00 1000 W, 6:30 0 W (Sonnenuntergang)
  const m = wattsToHours({ [iso(h)]: 0, [iso(h + 36e5)]: 1000, [iso(h + 72e5)]: 1000, [iso(h + 90e5)]: 0 });
  assert.equal(m.get(h), 500);
  assert.equal(m.get(h + 36e5), 1000);
  assert.equal(m.get(h + 72e5), 250); // halbe Stunde von 1000 auf 0 → 250 Wh
  assert.equal(m.size, 3);
});
test('Anlagendaten prüfen', () => {
  assert.ok(validSite(null));
  assert.ok(validSite({ lat: 51, lon: 7, planes: [] }));
  assert.ok(validSite({ lat: 51, lon: 7, planes: [{ dec: 35, az: 0, kwp: 0 }] }));
  assert.equal(validSite({ lat: 51, lon: 7, planes: [{ dec: 35, az: -90, kwp: 5 }, { dec: 35, az: 90, kwp: 5 }] }), null);
});

test('Prognose: Einstellungen, Abruf je Dachfläche, Anzeige im Tagesdiagramm, Sperre bei zu vielen Abrufen', async () => {
  const calls = [];
  let mode = 'ok';
  const now = Date.now(), h0 = Math.floor(now / 36e5) * 36e5;
  const fcFetch = async url => {
    calls.push(url);
    const J = (status, body, headers = {}) => ({ ok: status < 400, status, json: async () => body, headers: { get: k => headers[k.toLowerCase()] ?? null } });
    if (url.includes('geocoding')) return J(200, { results: [{ name: 'Musterstadt', latitude: 51.12345, longitude: 7.54321, admin1: 'NRW', country: 'Deutschland', postcodes: ['12345'] }] });
    if (mode === 'limit') return J(429, { message: { text: 'Rate limit' } }, { 'x-ratelimit-reset': '1200' });
    return J(200, { result: { watts: { [iso(h0 - 36e5)]: 0, [iso(h0)]: 2000, [iso(h0 + 36e5)]: 2000, [iso(h0 + 72e5)]: 0 } } });
  };
  const cfg = loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), 'sp-')), ADMIN_PASSWORD: 'geheim', INFLUX_TOKEN: 'x' });
  const t = Date.UTC(2026, 11, 12, 10);
  const { server, store } = createApp(cfg, { fetchHours: async (_c, pairs, _s, _e, on) => { for (const p of pairs) on(t, `${p.m}/${p.f}`, 4321); }, fetchLast: async () => [], fetchSchema: async () => ({}), fcFetch });
  await store.syncAll();
  await new Promise(r => server.listen(0, r));
  const b = `http://127.0.0.1:${server.address().port}`, J = { 'Content-Type': 'application/json' };
  try {
    let i = await (await fetch(b + '/api/forecast')).json();
    assert.equal(i.configured, false); assert.equal(i.site, undefined);
    assert.equal((await fetch(b + '/api/forecast/site', { method: 'PUT', headers: J, body: '{}' })).status, 401);
    const cookie = (await fetch(b + '/api/login', { method: 'POST', headers: J, body: '{"password":"geheim"}' })).headers.get('set-cookie').split(';')[0];
    const H = { ...J, cookie };
    const g = await (await fetch(b + '/api/forecast/geocode?q=12345', { headers: H })).json();
    assert.deepEqual(g[0], { name: 'Musterstadt', region: '12345, NRW, Deutschland', lat: 51.1235, lon: 7.5432 });
    assert.equal((await fetch(b + '/api/forecast/site', { method: 'PUT', headers: H, body: JSON.stringify({ lat: 51.1, lon: 7.5, planes: [{ dec: 35, az: 0, kwp: 0 }] }) })).status, 400);
    const site = { place: 'Musterstadt', lat: 51.1235, lon: 7.5432, planes: [{ name: 'Ost', dec: 30, az: -90, kwp: 4.5 }, { name: 'West', dec: 30, az: 90, kwp: 4.5 }] };
    assert.equal((await fetch(b + '/api/forecast/site', { method: 'PUT', headers: H, body: JSON.stringify(site) })).status, 200);
    await new Promise(r => setTimeout(r, 100));
    const est = calls.filter(u => u.includes('/estimate/'));
    assert.equal(est.length, 2);
    assert.match(est[0], /\/estimate\/51\.1235\/7\.5432\/30\/-90\/4\.5\?time=iso8601$/);
    i = await (await fetch(b + '/api/forecast', { headers: H })).json();
    assert.equal(i.configured, true); assert.equal(i.site.planes.length, 2); assert.equal(i.error, null);
    const kwh = i.days.reduce((a, d) => a + d.kwh, 0);
    assert.ok(Math.abs(kwh - 2 * (1 + 2 + 1)) < 1e-9, 'zwei Flächen addiert: ' + kwh);
    const today = new Date(h0).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const r = await (await fetch(b + `/api/range?range=day&date=${today}`)).json();
    assert.equal(r.forecast[new Date(h0).toISOString()], 4); // 2 Flächen × 2000 W
    // Knopf gleich wieder: höchstens alle 10 Minuten
    assert.equal((await fetch(b + '/api/forecast/refresh', { method: 'POST', headers: H, body: '{}' })).status, 429);
    // Zu viele Abrufe beim Anbieter: Fehler merken, gesperrt bis zur Freigabe, alte Werte bleiben
    mode = 'limit';
    assert.equal((await fetch(b + '/api/forecast/site', { method: 'PUT', headers: H, body: JSON.stringify(site) })).status, 200);
    await new Promise(r => setTimeout(r, 100));
    i = await (await fetch(b + '/api/forecast', { headers: H })).json();
    assert.match(i.error, /zu viele/); assert.ok(i.blockedUntil > Date.now() + 1100e3);
    assert.ok(i.days.length >= 1, 'gleiche Anlagendaten: alte Prognose bleibt');
  } finally { server.close(); }
});
