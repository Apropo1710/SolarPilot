import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function openDb(dir) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'solarpilot.db'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS prices(
      valid_from TEXT PRIMARY KEY, buy_ct REAL NOT NULL, base_eur_month REAL NOT NULL, feed_ct REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS consumers(
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, measurement TEXT NOT NULL,
      field TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#f59e0b', sort INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS iob_objects(id TEXT PRIMARY KEY, name TEXT NOT NULL, dev TEXT NOT NULL DEFAULT '', unit TEXT NOT NULL, role TEXT NOT NULL) WITHOUT ROWID;
  `);
  // Seit 0.7: ioBroker-Datenpunkt je Verbraucher (nur hinzufügen, damit ältere Versionen weiter laufen).
  if (!db.prepare('PRAGMA table_info(consumers)').all().some(c => c.name === 'iob_id')) db.exec('ALTER TABLE consumers ADD COLUMN iob_id TEXT');
  return db;
}
const tx = (db, fn) => { db.exec('BEGIN'); try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };

export const getPrices = db => db.prepare('SELECT * FROM prices ORDER BY valid_from').all();
export function setPrices(db, list) {
  tx(db, () => {
    db.exec('DELETE FROM prices');
    const ins = db.prepare('INSERT INTO prices(valid_from,buy_ct,base_eur_month,feed_ct) VALUES(?,?,?,?)');
    for (const p of list) ins.run(p.valid_from, p.buy_ct, p.base_eur_month, p.feed_ct ?? 0);
  });
}
export const getConsumers = db => db.prepare('SELECT * FROM consumers ORDER BY sort,id').all();
export function setConsumers(db, list) {
  tx(db, () => {
    const keep = list.filter(c => c.id).map(c => Number(c.id));
    for (const row of db.prepare('SELECT id FROM consumers').all()) if (!keep.includes(row.id)) db.prepare('DELETE FROM consumers WHERE id=?').run(row.id);
    list.forEach((c, i) => {
      const iob = c.iob_id || null;
      if (c.id) db.prepare('UPDATE consumers SET name=?,measurement=?,field=?,color=?,sort=?,iob_id=? WHERE id=?').run(c.name, c.measurement, c.field, c.color, i, iob, c.id);
      else db.prepare('INSERT INTO consumers(name,measurement,field,color,sort,iob_id) VALUES(?,?,?,?,?,?)').run(c.name, c.measurement, c.field, c.color, i, iob);
    });
  });
}
export function getSetting(db, key) { return db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value ?? null; }
export function setSetting(db, key, value) { db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value); }
