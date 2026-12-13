// Dünner InfluxDB-2-Client: Flux-Abfrage, annotiertes CSV parsen.
export function splitCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
export function parseCsv(text) {
  const rows = []; let head = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw || raw.startsWith('#')) continue;
    const cells = splitCsvLine(raw);
    if (cells[0] === '' && cells[1] === 'result') { head = cells; continue; }
    if (!head) continue;
    const o = {}; head.forEach((h, i) => { if (h) o[h] = cells[i]; });
    rows.push(o);
  }
  return rows;
}
// Fehlen Organisation oder Bucket in den Einstellungen, werden sie aus der InfluxDB nachgeschlagen und nur im Speicher ergänzt
// (zeigt sich dann in den Einstellungen). Eindeutig ist ein Bucket nur, wenn es genau ein Nutzer-Bucket gibt (ohne System-Buckets mit "_").
// Höchstens ein Versuch pro Minute. Klappt es nicht (Token darf die Liste nicht lesen), kommt eine klare Meldung.
export async function ensureConn(cfg) {
  if (cfg.org && cfg.bucket) return;
  if (!cfg._tried || Date.now() - cfg._tried > 60e3) {
    cfg._tried = Date.now();
    const head = { headers: { Authorization: `Token ${cfg.token}` }, signal: AbortSignal.timeout(15000) };
    try {
      const b = await fetch(`${cfg.url}/api/v2/buckets?limit=100${cfg.bucket ? '&name=' + encodeURIComponent(cfg.bucket) : ''}`, head);
      if (b.ok) {
        const list = ((await b.json()).buckets || []).filter(x => cfg.bucket || !x.name.startsWith('_'));
        if (list.length === 1 || (!cfg.bucket && list.some(x => x.name === 'solectrus'))) {
          const x = list.length === 1 ? list[0] : list.find(y => y.name === 'solectrus');
          if (!cfg.bucket) cfg.bucket = x.name;
          if (!cfg.org) {
            const o = await fetch(`${cfg.url}/api/v2/orgs/${x.orgID}`, head);
            if (o.ok) cfg.org = (await o.json()).name || '';
            else cfg.orgId = x.orgID;
          }
        }
      }
    } catch { /* unten Meldung */ }
  }
  if (!cfg.bucket) throw new Error('Bucket fehlt: Bitte unter Einstellungen → Datenquelle eintragen.');
  if (!cfg.org && !cfg.orgId) throw new Error('Organisation fehlt: Bitte unter Einstellungen → Datenquelle eintragen.');
}
const orgParam = cfg => cfg.org ? `org=${encodeURIComponent(cfg.org)}` : `orgID=${cfg.orgId}`;
export async function query(cfg, flux) {
  await ensureConn(cfg);
  const r = await fetch(`${cfg.url}/api/v2/query?${orgParam(cfg)}`, {
    method: 'POST',
    headers: { Authorization: `Token ${cfg.token}`, 'Content-Type': 'application/vnd.flux', Accept: 'application/csv' },
    body: flux,
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error(`InfluxDB ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return parseCsv(await r.text());
}
const q = s => JSON.stringify(String(s));
const cond = pairs => pairs.map(p => `(r._measurement == ${q(p.m)} and r._field == ${q(p.f)})`).join(' or ');

// Stundenmittel je Messreihe, gestreamt: Zeile für Zeile an onRow(t, key, v), ohne die ganze Antwort im Speicher zu halten.
export async function hourly(cfg, pairs, startIso, stopIso, onRow) {
  await ensureConn(cfg);
  const flux = `from(bucket: ${q(cfg.bucket)})
  |> range(start: ${startIso}, stop: ${stopIso})
  |> filter(fn: (r) => ${cond(pairs)})
  |> aggregateWindow(every: 1h, fn: mean, createEmpty: false, timeSrc: "_start")
  |> keep(columns: ["_time", "_measurement", "_field", "_value"])`;
  const r = await fetch(`${cfg.url}/api/v2/query?${orgParam(cfg)}`, {
    method: 'POST',
    headers: { Authorization: `Token ${cfg.token}`, 'Content-Type': 'application/vnd.flux', Accept: 'application/csv' },
    body: flux,
    signal: AbortSignal.timeout(180000),
  });
  if (!r.ok) throw new Error(`InfluxDB ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const dec = new TextDecoder();
  let rest = '', idx = null;
  const line = raw => {
    if (!raw || raw.startsWith('#')) return;
    const c = splitCsvLine(raw);
    if (c[0] === '' && c[1] === 'result') { idx = { t: c.indexOf('_time'), m: c.indexOf('_measurement'), f: c.indexOf('_field'), v: c.indexOf('_value') }; return; }
    if (!idx || c[idx.v] === '' || c[idx.v] == null) return;
    onRow(Date.parse(c[idx.t]), `${c[idx.m]}/${c[idx.f]}`, Number(c[idx.v]));
  };
  for await (const chunk of r.body) {
    rest += dec.decode(chunk, { stream: true });
    const lines = rest.split(/\r?\n/);
    rest = lines.pop();
    for (const l of lines) line(l);
  }
  line(rest + dec.decode());
}
// Letzter Wert je Messreihe in den letzten 30 Minuten.
export async function last(cfg, pairs) {
  await ensureConn(cfg);
  const flux = `from(bucket: ${q(cfg.bucket)})
  |> range(start: -30m)
  |> filter(fn: (r) => ${cond(pairs)})
  |> last()
  |> keep(columns: ["_time", "_measurement", "_field", "_value"])`;
  return (await query(cfg, flux)).filter(r => r._value !== '').map(r => ({ t: Date.parse(r._time), key: `${r._measurement}/${r._field}`, v: Number(r._value) }));
}
// Zur Prüfung der Datenquelle: welche Measurements und Felder gibt es?
export async function schema(cfg) {
  await ensureConn(cfg);
  const flux = `import "influxdata/influxdb/schema"
schema.measurements(bucket: ${q(cfg.bucket)})`;
  const ms = (await query(cfg, flux)).map(r => r._value);
  const out = {};
  for (const m of ms) {
    const f = `import "influxdata/influxdb/schema"
schema.measurementFieldKeys(bucket: ${q(cfg.bucket)}, measurement: ${q(m)})`;
    out[m] = (await query(cfg, f)).map(r => r._value);
  }
  return out;
}
