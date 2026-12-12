// Das ioBroker-Skript (iobroker/solarpilot-bote.js) läuft hier in einem nachgebauten ioBroker-JavaScript-Adapter
// gegen einen echten SolarPilot-Server und eine Fake-InfluxDB. Gerätetest im echten ioBroker ersetzt das nicht.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';

const OBJ = {
  'shelly.0.SHPLG-S#E19307#1': { type: 'device', common: { name: 'Kühlschrank' } },
  'shelly.0.SHPLG-S#E19307#1.Relay0': { type: 'channel', common: { name: 'Relay0' } },
  'shelly.0.SHPLG-S#E19307#1.Relay0.Power': { type: 'state', common: { name: 'Power', type: 'number', unit: 'W', role: 'value.power', read: true } },
  'shelly.0.SHPLG-S#E19307#1.Relay0.Energy': { type: 'state', common: { name: 'Energy', type: 'number', unit: 'Wh', role: 'value.power.consumption' } },
  'shelly.0.SHPLG-S#E19307#1.online': { type: 'state', common: { name: 'online', type: 'boolean' } },
  'zigbee.0.0x1234': { type: 'device', common: { name: { de: 'Waschmaschine', en: 'Washer' } } },
  'zigbee.0.0x1234.load_power': { type: 'state', common: { name: 'Leistung', type: 'number', unit: 'W', role: 'value.power' } },
  'zigbee.0.0x1234.voltage': { type: 'state', common: { name: 'Spannung', type: 'number', unit: 'V', role: 'value.voltage' } },
  'zigbee.0.0x1234.available': { type: 'state', common: { name: 'available', type: 'boolean' } },
  'hm-rpc.0.ABC': { type: 'device', common: { name: 'Steckdose Keller' } },
  'hm-rpc.0.ABC.2.POWER': { type: 'state', common: { name: 'POWER', type: 'number', unit: 'W', role: 'value.power' } },
  'hm-rpc.0.ABC.0.UNREACH': { type: 'state', common: { name: 'UNREACH', type: 'boolean' } },
  'senec.0.ENERGY.GUI_INVERTER_POWER': { type: 'state', common: { name: 'PV', type: 'number', unit: 'kW', role: 'value.power.active' } },
  'mqtt.0.tasmota.Leistung': { type: 'state', common: { name: 'Leistung', type: 'number', unit: 'W', role: 'value' } },
  'mqtt.0.tasmota.PowerLimit': { type: 'state', common: { name: 'Limit', type: 'number', unit: 'W', role: 'level' } },
  'alias.0.Kuehlschrank.Power': { type: 'state', common: { name: 'Power', type: 'number', unit: 'W', role: 'value.power' } },
  'javascript.0.temp': { type: 'state', common: { name: 'x', type: 'number' } },
};
const ST = {
  'shelly.0.SHPLG-S#E19307#1.Relay0.Power': 85.27, 'shelly.0.SHPLG-S#E19307#1.Relay0.Energy': 1000, 'shelly.0.SHPLG-S#E19307#1.online': true,
  'zigbee.0.0x1234.load_power': 2100, 'zigbee.0.0x1234.voltage': 230, 'zigbee.0.0x1234.available': false,
  'hm-rpc.0.ABC.2.POWER': 3.4, 'hm-rpc.0.ABC.0.UNREACH': false, 'senec.0.ENERGY.GUI_INVERTER_POWER': 1.25,
  'mqtt.0.tasmota.Leistung': 40, 'mqtt.0.tasmota.PowerLimit': 800, 'alias.0.Kuehlschrank.Power': 85, 'javascript.0.temp': 1,
};

function sandbox(code, logs) {
  const sched = [];
  const $ = sel => {
    const ids = Object.keys(OBJ).filter(id => OBJ[id].type === 'state' && (sel === 'state[unit]' ? OBJ[id].common.unit !== undefined : sel === 'state[type=number]' ? OBJ[id].common.type === 'number' : false));
    return { length: ids.length, each: fn => ids.forEach(fn) };
  };
  const ctx = {
    $, log: (t, l = 'info') => logs.push(`${l}: ${t}`), require: createRequire(import.meta.url), Buffer, console,
    existsObject: id => !!OBJ[id], existsState: id => id in ST,
    getObject: id => { if (!OBJ[id]) throw new Error('getObject ohne existsObject: ' + id); return structuredClone(OBJ[id]); },
    getState: id => { if (!(id in ST)) throw new Error('getState ohne existsState: ' + id); return { val: ST[id], ack: true }; },
    schedule: (_c, fn) => sched.push(fn), setInterval: () => 1, clearInterval: () => {}, onStop: () => {},
  };
  vm.runInNewContext(code, ctx);
  return { sched };
}
const until = async (fn, ms = 5000) => { for (const t = Date.now() + ms; Date.now() < t;) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 20)); } throw new Error('Zeitüberschreitung'); };

test('Bote-Skript: Erkennung, Shelly-Zuordnung, Objektbaum, Schreiben mit Offline-Erkennung', async t => {
  const writes = [];
  const influx = createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { writes.push({ url: req.url, auth: req.headers.authorization, body: b }); res.writeHead(204); res.end(); }); });
  await new Promise(r => influx.listen(0, r));
  const cfg = loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), 'sp-')), ADMIN_PASSWORD: 'geheim1', INFLUX_TOKEN: 'tok', INFLUX_ORG: 'meinorg', INFLUX_BUCKET: 'meinbucket', INFLUX_URL: `http://127.0.0.1:${influx.address().port}` });
  const { server, db } = createApp(cfg, { fetchHours: async () => {}, fetchLast: async () => [], fetchSchema: async () => ({}) });
  await new Promise(r => server.listen(0, r));
  t.after(() => { server.close(); influx.close(); });
  const base = `http://127.0.0.1:${server.address().port}`, J = { 'Content-Type': 'application/json' };
  const l = await fetch(base + '/api/login', { method: 'POST', headers: J, body: '{"password":"geheim1"}' });
  const H = { ...J, cookie: l.headers.get('set-cookie').split(';')[0] };
  await fetch(base + '/api/consumers', { method: 'PUT', headers: H, body: JSON.stringify([{ name: 'Kühlschrank', measurement: 'shelly_SHPLG-S_E19307_1_Relay0', field: 'power' }]) });
  const code = await (await fetch(base + '/api/iob/script?url=' + encodeURIComponent(base), { headers: H })).text();
  const logs = [], { sched } = sandbox(code, logs);

  // Start: Geräteliste und Objektbaum kommen von selbst, der Shelly wird zugeordnet.
  const cl = await until(async () => { const c = await (await fetch(base + '/api/iob/candidates', { headers: H })).json(); return c.at && c; });
  const sure = cl.list.filter(x => x.sure).map(x => x.id).sort(), unsure = cl.list.filter(x => !x.sure).map(x => x.id);
  assert.deepEqual(sure, ['hm-rpc.0.ABC.2.POWER', 'senec.0.ENERGY.GUI_INVERTER_POWER', 'shelly.0.SHPLG-S#E19307#1.Relay0.Power', 'zigbee.0.0x1234.load_power']);
  assert.deepEqual(unsure, ['mqtt.0.tasmota.Leistung']);
  const sh = cl.list.find(x => x.id.startsWith('shelly'));
  assert.equal(sh.device, 'Kühlschrank'); assert.equal(sh.used, 'Kühlschrank');
  assert.equal(cl.list.find(x => x.id.startsWith('zigbee')).device, 'Waschmaschine');
  assert.equal(cl.list.find(x => x.id.startsWith('zigbee')).offline, true);
  assert.equal(cl.list.find(x => x.id.startsWith('senec')).val, 1250); // kW -> W
  const info = await until(async () => { const i = await (await fetch(base + '/api/iob', { headers: H })).json(); return i.treeCount && i; });
  assert.equal(info.treeCount, 10); // alle Zahlen-Datenpunkte
  assert.equal(db.prepare('SELECT iob_id FROM consumers').get().iob_id, 'shelly.0.SHPLG-S#E19307#1.Relay0.Power');

  // Weitere Verbraucher wählen und schreiben lassen.
  const cons = await (await fetch(base + '/api/consumers', { headers: H })).json();
  cons.push({ name: 'Waschmaschine', measurement: 'iob_zigbee_0_0x1234_load_power', field: 'power', iob_id: 'zigbee.0.0x1234.load_power' });
  cons.push({ name: 'PV', measurement: 'iob_senec', field: 'power', iob_id: 'senec.0.ENERGY.GUI_INVERTER_POWER' });
  cons.push({ name: 'Weg', measurement: 'iob_weg', field: 'power', iob_id: 'zigbee.0.gibtsnicht.power' });
  await fetch(base + '/api/consumers', { method: 'PUT', headers: H, body: JSON.stringify(cons) });
  // Neu gestartetes Skript holt die Auswahl sofort.
  const logs2 = [], s2 = sandbox(code, logs2);
  await until(() => logs2.some(t => t.includes('Leistungs-Datenpunkte erkannt')));
  await s2.sched[0]();
  await until(() => writes.length > 0);
  const w = writes.at(-1);
  assert.equal(w.auth, 'Token tok');
  assert.match(w.url, /org=meinorg&bucket=meinbucket&precision=s/);
  const lines = w.body.split('\n').map(x => x.replace(/ \d+$/, '')).sort();
  assert.deepEqual(lines, ['iob_senec power=1250', 'shelly_SHPLG-S_E19307_1_Relay0 power=85.3']); // Waschmaschine offline, "Weg" fehlt
  ST['zigbee.0.0x1234.available'] = true;
  await new Promise(r => setTimeout(r, 1100));
  await s2.sched[0]();
  await until(() => writes.length > 1);
  assert.ok(writes.at(-1).body.includes('iob_zigbee_0_0x1234_load_power power=2100'));
  // Status kommt beim nächsten Melden in SolarPilot an.
  assert.ok(!logs.concat(logs2).some(t => t.startsWith('error')), logs.concat(logs2).join('\n'));
});
