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
const { server, store } = createApp(cfg, { fetchHours: fakeHours, fetchLast: async () => [], fetchSchema: async () => ({}) });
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

const mk = (env, opts = {}) => {
  const dir = opts.dir || mkdtempSync(join(tmpdir(), 'sp-'));
  const c = loadConfig({ DATA_DIR: dir, ...env });
  const a = createApp(c, { fetchHours: fakeHours, fetchLast: async () => [], fetchSchema: async () => ({ m: ['f'] }) });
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

test('ioBroker-Bote: Schlüssel, Geräteliste, Shelly-Zuordnung, Objektbaum, Skript', async () => {
  const a = await mk({ ADMIN_PASSWORD: 'eins-zwei', INFLUX_TOKEN: 'tok1' });
  const l = await post(a.b, '/api/login', { password: 'eins-zwei' });
  const H = { cookie: l.headers.get('set-cookie').split(';')[0] };
  await post(a.b, '/api/consumers', [{ name: 'Teich', measurement: 'shelly_shellyoutdoorsg3_Teich_1_Relay0', field: 'power' }, { name: 'Klima', measurement: 'custom_01', field: 'power' }], H, 'PUT');
  assert.equal((await fetch(a.b + '/api/iob')).status, 401);
  const info = await (await fetch(a.b + '/api/iob', { headers: H })).json();
  assert.ok(info.key.length >= 20 && info.last === null);
  assert.equal((await post(a.b, '/api/bridge/poll', {}, { 'X-SolarPilot-Key': 'falsch' })).status, 401);
  const K = { 'X-SolarPilot-Key': info.key };
  let pr = await (await post(a.b, '/api/bridge/poll', { version: 1 }, K)).json();
  assert.equal(pr.influx.token, 'tok1');
  assert.deepEqual(pr.points, []);
  assert.equal(pr.tree, true); // Objektbaum fehlt -> einmal anfordern
  // Geräteliste: Shelly wird dem alten Verbraucher zugeordnet (Verlauf bleibt), Klima bleibt unberührt.
  const list = [{ id: 'shelly.0.shellyoutdoorsg3#Teich#1.Relay0.Power', device: 'Teich', unit: 'W', role: 'value.power', sure: true, val: 12.5 },
    { id: 'zigbee.0.0x1234.load_power', device: 'Waschmaschine', unit: 'W', role: 'value.power', sure: true, val: 0 }, { id: 'bad id' }];
  assert.equal((await post(a.b, '/api/bridge/candidates', { list }, K)).status, 200);
  const cons = await (await fetch(a.b + '/api/consumers', { headers: H })).json();
  assert.equal(cons[0].iob_id, 'shelly.0.shellyoutdoorsg3#Teich#1.Relay0.Power');
  assert.equal(cons[1].iob_id, null);
  const cl = await (await fetch(a.b + '/api/iob/candidates', { headers: H })).json();
  assert.equal(cl.list.length, 2);
  assert.equal(cl.list[0].used, 'Teich');
  assert.equal(cl.list[1].m, 'iob_zigbee_0_0x1234_load_power');
  // Scan-Wunsch wird genau einmal ans Skript gegeben.
  await post(a.b, '/api/iob/scan', {}, H);
  pr = await (await post(a.b, '/api/bridge/poll', { version: 1, stats: { at: 1, written: 1, total: 1, skipped: [], error: null } }, K)).json();
  assert.equal(pr.scan, true);
  assert.deepEqual(pr.points, [{ id: 'shelly.0.shellyoutdoorsg3#Teich#1.Relay0.Power', m: 'shelly_shellyoutdoorsg3_Teich_1_Relay0', f: 'power' }]);
  assert.equal((await (await post(a.b, '/api/bridge/poll', { version: 1 }, K)).json()).scan, false);
  // Objektbaum in zwei Paketen, Ebenen und Suche.
  await post(a.b, '/api/bridge/tree', { part: 0, list: [{ id: 'zigbee.0.0x1234.load_power', name: 'Leistung', unit: 'W', role: 'value.power' }, { id: 'zigbee.0.0x1234.voltage', name: 'Spannung', unit: 'V', role: 'value.voltage' }] }, K);
  await post(a.b, '/api/bridge/tree', { part: 1, last: true, list: [{ id: 'hm-rpc.0.ABC.2.POWER', name: 'Steckdose Keller', unit: 'W', role: 'value.power' }] }, K);
  const top = await (await fetch(a.b + '/api/iob/tree', { headers: H })).json();
  assert.deepEqual(top.items.map(x => [x.prefix, x.count]), [['hm-rpc.0.', 1], ['zigbee.0.', 2]]);
  const lvl = await (await fetch(a.b + '/api/iob/tree?prefix=zigbee.0.0x1234.', { headers: H })).json();
  assert.deepEqual(lvl.items.map(x => x.id), ['zigbee.0.0x1234.load_power', 'zigbee.0.0x1234.voltage']);
  const found = await (await fetch(a.b + '/api/iob/tree?q=keller', { headers: H })).json();
  assert.equal(found.items[0].id, 'hm-rpc.0.ABC.2.POWER');
  assert.equal((await (await fetch(a.b + '/api/iob', { headers: H })).json()).treeCount, 3);
  // Datenpunkt nachträglich ändern: Messreihe bleibt gleich.
  const c2 = (await (await fetch(a.b + '/api/consumers', { headers: H })).json()).map(c => c.name === 'Teich' ? { ...c, iob_id: 'hm-rpc.0.ABC.2.POWER' } : c);
  assert.equal((await post(a.b, '/api/consumers', c2, H, 'PUT')).status, 200);
  pr = await (await post(a.b, '/api/bridge/poll', { version: 1 }, K)).json();
  assert.deepEqual(pr.points, [{ id: 'hm-rpc.0.ABC.2.POWER', m: 'shelly_shellyoutdoorsg3_Teich_1_Relay0', f: 'power' }]);
  // Skript mit Adresse und Schlüssel, nur für Admin.
  assert.equal((await fetch(a.b + '/api/iob/script?url=http://nas:8090')).status, 401);
  assert.equal((await fetch(a.b + '/api/iob/script?url=nas', { headers: H })).status, 400);
  const js = await (await fetch(a.b + '/api/iob/script?url=http://nas:8090/', { headers: H })).text();
  assert.ok(js.includes("const SOLARPILOT = 'http://nas:8090';") && js.includes(`const KEY = '${info.key}';`));
  // Eigener Schreib-Token geht ans Skript, wird aber nie angezeigt.
  await post(a.b, '/api/iob/token', { token: 'schreib-tok' }, H, 'PUT');
  assert.equal((await (await post(a.b, '/api/bridge/poll', {}, K)).json()).influx.token, 'schreib-tok');
  const inf = await (await fetch(a.b + '/api/iob', { headers: H })).text();
  assert.ok(inf.includes('"writeTokenSet":true') && !inf.includes('schreib-tok'));
  await post(a.b, '/api/iob/token', { clear: true }, H, 'PUT');
  assert.equal((await (await post(a.b, '/api/bridge/poll', {}, K)).json()).influx.token, 'tok1');
  // Neuer Schlüssel: alter gilt nicht mehr.
  await post(a.b, '/api/iob/key', {}, H);
  assert.equal((await post(a.b, '/api/bridge/poll', {}, K)).status, 401);
  a.server.close();
});
