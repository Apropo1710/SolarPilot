// ioBroker-Anbindung über das Bote-Skript (iobroker/solarpilot-bote.js).
// SolarPilot fragt ioBroker nie selbst ab: Das Skript meldet sich alle paar Sekunden (poll), bekommt die gewählten
// Datenpunkte und den InfluxDB-Zugang, schreibt die Werte selbst in die InfluxDB und liefert auf Wunsch
// die erkannten Geräte (Kandidaten) und den Objektbaum (alle Zahlen-Datenpunkte).
import { readFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getSetting, setSetting, getConsumers, setConsumers } from './db.js';

export const SCRIPT_VERSION = 1;
const SCRIPT = new URL('../iobroker/solarpilot-bote.js', import.meta.url);
const MAX_CANDIDATES = 500;

// Messreihen-Name für einen Datenpunkt. Shelly wie beim alten Shelly-Skript (Verlauf bleibt erhalten), sonst iob_<id>.
export function measurementFor(id) {
  const clean = s => s.replace(/[^A-Za-z0-9_-]+/g, '_');
  const sh = /^shelly\.\d+\.(.+)\.Power$/.exec(id);
  return sh ? 'shelly_' + clean(sh[1]) : 'iob_' + clean(id);
}

const str = (v, n = 300) => String(v ?? '').slice(0, n);
const isId = id => typeof id === 'string' && id.length > 2 && id.length < 300 && /^[^\s*?"'`\\]+$/.test(id);

export function createBridge(db, { ic, onConsumers }) {
  let key = getSetting(db, 'iob_key');
  if (!key) { key = randomBytes(18).toString('base64url'); setSetting(db, 'iob_key', key); }
  let last = null;                              // letzter Kontakt des Skripts (nur im Speicher)
  let want = { scan: 0, tree: 0 }, sent = { scan: 0, tree: 0 }, treeAuto = 0, startedAt = Date.now();
  const json = k => { try { return JSON.parse(getSetting(db, k)); } catch { return null; } };

  const keyOk = given => {
    const a = Buffer.from(String(given || '')), b = Buffer.from(key);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const treeCount = () => db.prepare('SELECT count(*) n FROM iob_objects').get().n;

  // Vorhandene Verbraucher (z. B. Shelly aus dem alten Skript) bekommen ihren Datenpunkt automatisch, wenn der Name passt.
  function autoLink(list) {
    const cons = getConsumers(db); let changed = 0;
    for (const c of cons) {
      if (c.iob_id || c.field !== 'power') continue;
      const hit = list.find(x => measurementFor(x.id) === c.measurement);
      if (hit) { c.iob_id = hit.id; changed++; }
    }
    if (changed) { setConsumers(db, cons); onConsumers(); }
    return changed;
  }

  function poll(b) {
    const now = Date.now();
    last = { at: now, version: Number(b.version) || 0, stats: b.stats && typeof b.stats === 'object' ? {
      at: Number(b.stats.at) || null, written: Number(b.stats.written) || 0, total: Number(b.stats.total) || 0,
      skipped: Array.isArray(b.stats.skipped) ? b.stats.skipped.slice(0, 50).map(x => str(x)) : [], error: b.stats.error ? str(b.stats.error, 500) : null,
    } : null };
    // Objektbaum einmal von selbst holen, wenn er fehlt (höchstens stündlich nachfragen).
    if (!treeCount() && now - treeAuto > 36e5) { treeAuto = now; want.tree = now; }
    const out = {
      influx: { url: ic.url, org: ic.org, bucket: ic.bucket, token: getSetting(db, 'iob_write_token') || ic.token },
      points: getConsumers(db).filter(c => c.iob_id).map(c => ({ id: c.iob_id, m: c.measurement, f: c.field })),
      scan: want.scan > sent.scan, tree: want.tree > sent.tree,
    };
    if (out.scan) sent.scan = now; if (out.tree) sent.tree = now;
    return out;
  }

  function candidates(b) {
    if (!Array.isArray(b.list)) return 'Liste fehlt';
    const list = b.list.filter(x => x && isId(x.id)).slice(0, MAX_CANDIDATES).map(x => ({
      id: x.id, name: str(x.name, 120), device: str(x.device, 120), unit: str(x.unit, 10), role: str(x.role, 60),
      val: typeof x.val === 'number' && isFinite(x.val) ? x.val : null, sure: x.sure === true, offline: x.offline === true,
    }));
    setSetting(db, 'iob_candidates', JSON.stringify({ at: Date.now(), list }));
    autoLink(list.filter(x => x.sure));
    return null;
  }

  function tree(b) {
    if (!Array.isArray(b.list) || !Number.isInteger(b.part) || b.part < 0) return 'Liste fehlt';
    db.exec('BEGIN');
    try {
      if (b.part === 0) db.exec('DELETE FROM iob_objects');
      const ins = db.prepare('INSERT OR REPLACE INTO iob_objects(id,name,dev,unit,role) VALUES(?,?,?,?,?)');
      for (const x of b.list.slice(0, 2000)) if (x && isId(x.id)) ins.run(x.id, str(x.name, 120), str(x.dev, 120), str(x.unit, 10), str(x.role, 60));
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    if (b.last) setSetting(db, 'iob_tree_at', String(Date.now()));
    return null;
  }

  // Objektbaum: Kinder einer Ebene (prefix endet auf ".") oder Suche (q). Erste Ebene = Adapter-Instanz (z. B. "shelly.0").
  function browse(prefix, q) {
    const leaf = r => ({ id: r.id, name: r.name, dev: r.dev, unit: r.unit, role: r.role, m: measurementFor(r.id) });
    if (q) {
      const like = '%' + q.replace(/[%_\\]/g, c => '\\' + c) + '%';
      const rows = db.prepare("SELECT * FROM iob_objects WHERE id LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR dev LIKE ? ESCAPE '\\' ORDER BY id LIMIT 201").all(like, like, like);
      return { search: true, more: rows.length > 200, items: rows.slice(0, 200).map(leaf) };
    }
    const p = prefix || '';
    // Zeilen einzeln durchgehen statt alle auf einmal zu laden (Objektbaum kann zehntausende Einträge haben).
    const rows = p ? db.prepare('SELECT * FROM iob_objects WHERE id > ? AND id < ? ORDER BY id').iterate(p, p + '\uffff') : db.prepare('SELECT * FROM iob_objects ORDER BY id').iterate();
    const groups = new Map(), devs = new Map(), leaves = [];
    for (const r of rows) {
      const rest = r.id.slice(p.length).split('.');
      const take = !p ? Math.min(2, rest.length) : 1;
      if (rest.length <= take) { leaves.push(leaf(r)); continue; }
      const g = p + rest.slice(0, take).join('.') + '.';
      groups.set(g, (groups.get(g) || 0) + 1);
      // Gerätename an der Ebene zeigen, wenn alle Datenpunkte darunter zum selben Gerät gehören.
      if (!devs.has(g)) devs.set(g, r.dev); else if (devs.get(g) !== r.dev) devs.set(g, '');
    }
    return { items: [...[...groups].map(([g, n]) => ({ prefix: g, label: g.slice(p.length, -1), dev: g.split('.').length > 3 ? devs.get(g) || '' : '', count: n })), ...leaves] };
  }

  function info() {
    const c = json('iob_candidates'), t = getSetting(db, 'iob_tree_at');
    return { key, last, writeTokenSet: !!getSetting(db, 'iob_write_token'), scriptVersion: SCRIPT_VERSION, candidatesAt: c?.at ?? null, treeAt: t ? Number(t) : null, treeCount: treeCount(), since: startedAt };
  }
  function candidateList() {
    const c = json('iob_candidates') || { at: null, list: [] }, used = new Map();
    for (const x of getConsumers(db)) { if (x.iob_id) used.set(x.iob_id, x.name); used.set('m:' + x.measurement, x.name); }
    return { at: c.at, requested: want.scan, list: c.list.map(x => ({ ...x, m: measurementFor(x.id), used: used.get(x.id) ?? used.get('m:' + measurementFor(x.id)) ?? null })) };
  }
  function script(url) {
    const u = String(url || '').trim().replace(/\/$/, '');
    if (!/^https?:\/\/[^\s/'"\\]+$/.test(u)) return null;
    return readFileSync(SCRIPT, 'utf8').replace("'__SOLARPILOT__'", JSON.stringify(u).replace(/"/g, "'")).replace("'__KEY__'", `'${key}'`);
  }
  // Eigener Schreib-Token fürs Skript, falls der SolarPilot-Token nur lesen darf. Leer = SolarPilot-Token nehmen.
  function setWriteToken(t) { setSetting(db, 'iob_write_token', String(t ?? '').trim()); }
  function newKey() { key = randomBytes(18).toString('base64url'); setSetting(db, 'iob_key', key); last = null; return key; }

  return {
    keyOk, poll, candidates, setWriteToken, tree, browse, info, candidateList, script, newKey,
    requestScan() { want.scan = Date.now(); return want.scan; },
    requestTree() { want.tree = Date.now(); return want.tree; },
  };
}
