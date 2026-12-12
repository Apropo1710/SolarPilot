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

const mk = (env, opts = {}) => {
  const dir = opts.dir || mkdtempSync(join(tmpdir(), 'sp-'));
  const c = loadConfig({ DATA_DIR: dir, ...env });
  const a = createApp(c, { fetchHours: fakeHours, fetchLast: async () => [], fetchSchema: async () => ({ m: ['f'] }), fetchPlugs: async () => [] });
  return new Promise(r => a.server.listen(0, () => r({ ...a, dir, c, b: `http://127.0.0.1:${a.server.address().port}` })));
};
const post = (b, path, body, headers = {}, method = 'POST') => fetch(b + path, { method, headers: { ...J, ...headers }, body: JSON.stringify(body) });

test('Ersteinrichtung im Browser: ohne Passwort/Token, einmalig, danach Login', async () => {
  const a = await mk({});
  const me = await (await fetch(a.b + '/api/me')).json();
  assert.equal(me.setupNeeded, true);
  assert.equal((await post(a.b, '/api/login', { password: '' })).status, 401);
  assert.equal((await post(a.b, '/api/setup', { password: 'kurz', url: 'http://x:8086', org: 'o', bucket: 'b', token: 't' })).status, 400);
  assert.equal((await post(a.b, '/api/setup', { password: 'langgenug', url: 'x', org: 'o', bucket: 'b', token: 't' })).status, 400);
  assert.equal((await post(a.b, '/api/setup', { password: 'langgenug', url: 'http://x:8086', org: 'o', bucket: 'b', token: '' })).status, 400);
  const ok = await post(a.b, '/api/setup', { password: 'langgenug', url: 'http://influx:8086/', org: 'o', bucket: 'b', token: 'tok' });
  assert.equal(ok.status, 200);
  const H = { cookie: ok.headers.get('set-cookie').split(';')[0] };
  assert.equal((await post(a.b, '/api/setup', { password: 'andere123', url: 'http://x:1', org: 'o', bucket: 'b', token: 't' })).status, 403);
  const cn = await (await fetch(a.b + '/api/connection', { headers: H })).json();
  assert.deepEqual(cn, { url: 'http://influx:8086', org: 'o', bucket: 'b', tokenSet: true });
  assert.equal(a.c.influx.token, 'tok');
  assert.equal((await post(a.b, '/api/login', { password: 'langgenug' })).status, 200);
  assert.equal((await fetch(a.b + '/api/connection')).status, 401);
  assert.equal((await (await fetch(a.b + '/api/me')).json()).setupNeeded, false);
  a.server.close();
});

test('Übergang: Umgebungsvariablen werden übernommen, Passwort nur als Hash, Neustart ohne Variablen klappt', async () => {
  const a = await mk({ ADMIN_PASSWORD: 'altes-pw', INFLUX_TOKEN: 'geheim-token', INFLUX_ORG: 'meineorg' });
  assert.equal((await post(a.b, '/api/login', { password: 'altes-pw' })).status, 200);
  const stored = Object.fromEntries(a.db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value]));
  assert.ok(stored.admin_hash.startsWith('scrypt$') && !stored.admin_hash.includes('altes-pw'));
  assert.equal(stored.influx_token, 'geheim-token');
  assert.equal(stored.influx_org, 'meineorg');
  a.server.close(); a.db.close();
  const b = await mk({}, { dir: a.dir }); // Compose ohne Geheimnisse
  assert.equal((await post(b.b, '/api/login', { password: 'altes-pw' })).status, 200);
  assert.equal(b.c.influx.token, 'geheim-token');
  assert.equal(b.c.influx.org, 'meineorg');
  assert.equal((await (await fetch(b.b + '/api/me')).json()).setupNeeded, false);
  b.server.close(); b.db.close();
  const c = await mk({ ADMIN_PASSWORD_RESET: 'notfall-pw' }, { dir: a.dir });
  assert.equal((await post(c.b, '/api/login', { password: 'notfall-pw' })).status, 200);
  c.server.close();
});

test('Passwort und Verbindung in den Einstellungen ändern, Token wird nie ausgegeben', async () => {
  const a = await mk({ ADMIN_PASSWORD: 'eins-zwei', INFLUX_TOKEN: 'tok1' });
  const l = await post(a.b, '/api/login', { password: 'eins-zwei' });
  const H = { cookie: l.headers.get('set-cookie').split(';')[0] };
  const put = (path, body) => post(a.b, path, body, H, 'PUT');
  assert.equal((await put('/api/connection', { url: 'ftp://x', org: 'o', bucket: 'b' })).status, 400);
  const r = await put('/api/connection', { url: 'http://neu:8086', org: 'o2', bucket: 'b2', token: '' });
  const txt = JSON.stringify(await r.json());
  assert.ok(!txt.includes('tok1'));
  assert.equal(a.c.influx.url, 'http://neu:8086');
  assert.equal(a.c.influx.token, 'tok1'); // leer = behalten
  await put('/api/connection', { url: 'http://neu:8086', org: 'o2', bucket: 'b2', token: 'tok2' });
  assert.equal(a.c.influx.token, 'tok2');
  assert.equal((await put('/api/password', { current: 'falsch', password: 'neues-pw1' })).status, 401);
  assert.equal((await put('/api/password', { current: 'eins-zwei', password: 'kurz' })).status, 400);
  const ch = await put('/api/password', { current: 'eins-zwei', password: 'neues-pw1' });
  assert.equal(ch.status, 200);
  const H2 = { cookie: ch.headers.get('set-cookie').split(';')[0] };
  assert.equal((await fetch(a.b + '/api/connection', { headers: H })).status, 401); // alte Sitzung ungültig
  assert.equal((await fetch(a.b + '/api/connection', { headers: H2 })).status, 200);
  assert.equal((await post(a.b, '/api/login', { password: 'eins-zwei' })).status, 401);
  assert.equal((await post(a.b, '/api/login', { password: 'neues-pw1' })).status, 200);
  a.server.close();
});
