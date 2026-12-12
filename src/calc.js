// Reine Rechenfunktionen: Zeiträume, Preise, Kosten. Keine I/O, gut testbar.
const pad = n => String(n).padStart(2, '0');
export const HISTORY_FROM = '2022-01-01'; // Beginn von "Gesamt" und der gespeicherten Historie

// Intl-Formatter sind teuer (nativer Speicher): je Zeitzone nur einmal anlegen.
const fmtCache = new Map();
const fmt = (kind, tz) => {
  const k = kind + tz;
  if (!fmtCache.has(k)) fmtCache.set(k, kind === 'd'
    ? new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    : new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  return fmtCache.get(k);
};
export function localDate(ms, tz) {
  return fmt('d', tz).format(ms);
}
function offsetMs(ms, tz) {
  const p = Object.fromEntries(fmt('o', tz).formatToParts(ms).map(x => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
// Lokaler Mitternacht von "YYYY-MM-DD" als UTC-Millisekunden.
export function dayStart(dateStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  return t;
}
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
}
// Zeitraum: [start, stop) in ms, Gruppierung, und Datumsgrenzen.
export function rangeFor(range, date, tz, until) {
  const [y, m] = date.split('-').map(Number);
  let from, to, gran;
  if (range === 'day') { from = date; to = addDays(date, 1); gran = 'hour'; }
  else if (range === 'week') {
    const wd = (new Date(Date.UTC(...date.split('-').map((v, i) => i === 1 ? v - 1 : +v))).getUTCDay() + 6) % 7;
    from = addDays(date, -wd); to = addDays(from, 7); gran = 'day';
  } else if (range === 'month') { from = `${y}-${pad(m)}-01`; to = m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`; gran = 'day'; }
  else if (range === 'year') { from = `${y}-01-01`; to = `${y + 1}-01-01`; gran = 'month'; }
  else if (range === 'all') { from = HISTORY_FROM; to = addDays(localDate(Date.now(), tz), 1); gran = 'month'; }
  else if (range === 'custom') {
    // Eigener Zeitraum: von "date" bis einschließlich "until"; Auflösung je nach Länge.
    from = date < HISTORY_FROM ? HISTORY_FROM : date; to = addDays(until && until >= from ? until : from, 1);
    const days = Math.round((Date.UTC(...to.split('-').map((v, i) => i === 1 ? v - 1 : +v)) - Date.UTC(...from.split('-').map((v, i) => i === 1 ? v - 1 : +v))) / 864e5);
    gran = days <= 3 ? 'hour' : days <= 120 ? 'day' : 'month';
  }
  else throw new Error('unbekannter Zeitraum');
  return { from, to, start: dayStart(from, tz), stop: dayStart(to, tz), gran };
}
export function priceAt(prices, dateStr) {
  let p = null;
  for (const x of prices) { if (x.valid_from <= dateStr) p = x; else break; }
  return p;
}
const nz = v => (v == null || Number.isNaN(v) ? null : v);
const F = ['pv', 'house', 'import', 'export', 'charge', 'discharge', 'rest'];
const CF = ['gridCost', 'base', 'feedRevenue', 'saving'];
// Summe mit null-Bedeutung: bleibt null, solange kein Wert dazukam.
const add = (o, k, v) => { if (v != null) o[k] = (o[k] ?? 0) + v; };
const emptyAgg = (ids) => {
  const a = { hours: 0, socSum: 0, socN: 0, cons: {}, cost: null };
  for (const f of F) a[f] = null;
  for (const id of ids) a.cons[id] = null;
  return a;
};
function addCost(a, priced, costIds) {
  if (!priced) return;
  if (!a.cost) { a.cost = { cons: {} }; for (const f of CF) a.cost[f] = null; for (const id of costIds) a.cost.cons[id] = null; }
  for (const f of CF) add(a.cost, f, priced[f]);
  for (const id of costIds) add(a.cost.cons, id, priced.cons[id]);
}

// Rechnet Stundenwerte (kWh je Stunde) Stunde für Stunde in Zeiträume um, ohne alle Stunden im Speicher zu halten.
// Stunden müssen zeitlich sortiert hereinkommen. h = {t, v:{pv,house,import,export,charge,discharge,soc,c<id>}}
export function makeBuilder({ prices, consumers, tz, gran }) {
  const ids = consumers.map(c => c.id), costIds = [...ids, 'rest'];
  const buckets = [], tot = emptyAgg(ids);
  let cur = null, unpriced = 0, restNegative = 0, count = 0, lastDay = '', lastPrice = null, lastDayStart = Infinity, lastDayEnd = -Infinity;
  const finish = a => {
    const b = { key: a.key, t: a.t, hours: a.hours };
    for (const f of F) b[f] = a[f];
    b.soc = a.socN ? a.socSum / a.socN : null;
    b.cons = a.cons; b.cost = a.cost;
    return b;
  };
  return {
    add(h) {
      count++;
      const v = h.v;
      // Datum nur neu berechnen, wenn ein neuer Tag beginnt (spart Rechenzeit bei vielen Stunden).
      let date = lastDay;
      if (h.t >= lastDayEnd || h.t < lastDayStart) { date = localDate(h.t, tz); lastDay = date; lastPrice = priceAt(prices, date); lastDayStart = dayStart(date, tz); lastDayEnd = dayStart(addDays(date, 1), tz); }
      const price = lastPrice;
      const out = { pv: nz(v.pv), house: nz(v.house), import: nz(v.import), export: nz(v.export), charge: nz(v.charge), discharge: nz(v.discharge), rest: null };
      const soc = nz(v.soc), cons = {};
      let known = 0, anyCons = false;
      for (const id of ids) { const k = nz(v['c' + id]); cons[id] = k; if (k != null) { known += k; anyCons = true; } }
      let priced = null;
      if (out.house != null && out.import != null) {
        if (!price) unpriced++;
        else {
          const share = out.house > 0 ? Math.min(1, out.import / out.house) : 0;
          const buy = price.buy_ct / 100;
          priced = { gridCost: out.import * buy, feedRevenue: (out.export ?? 0) * price.feed_ct / 100, saving: Math.max(0, out.house - out.import) * buy, base: price.base_eur_month * 12 / 365 / 24, cons: {} };
          for (const id of ids) if (cons[id] != null) priced.cons[id] = cons[id] * share * buy;
          const rest = out.house - known;
          if (rest < 0) restNegative++;
          out.rest = Math.max(0, rest);
          priced.cons.rest = out.rest * share * buy;
        }
      }
      if (out.rest == null && out.house != null) out.rest = Math.max(0, out.house - (anyCons ? known : 0));
      const key = gran === 'hour' ? new Date(h.t).toISOString() : gran === 'day' ? date : gran === 'month' ? date.slice(0, 7) : date.slice(0, 4);
      if (!cur || cur.key !== key) { if (cur) buckets.push(finish(cur)); cur = emptyAgg(ids); cur.key = key; cur.t = h.t; }
      for (const a of [cur, tot]) {
        a.hours++;
        for (const f of F) add(a, f, out[f]);
        for (const id of ids) add(a.cons, id, cons[id]);
        addCost(a, priced, costIds);
      }
      if (soc != null) { cur.socSum += soc; cur.socN++; }
    },
    result() {
      if (cur) { buckets.push(finish(cur)); cur = null; }
      const totals = { unpricedHours: unpriced, restNegativeHours: restNegative, hours: count };
      for (const f of F) totals[f] = tot[f];
      totals.cons = tot.cons; totals.cost = tot.cost;
      return { buckets, totals };
    },
  };
}
export function buildBuckets(hours, opts) {
  const b = makeBuilder(opts);
  for (const h of [...hours].sort((x, y) => x.t - y.t)) b.add(h);
  return b.result();
}

// Fasst Tageswerte zu Monaten zusammen (spart bei "Gesamt" einen zweiten Durchlauf über alle Stunden).
export function rollupMonths(buckets) {
  const out = [];
  for (const d of buckets) {
    const key = d.key.slice(0, 7);
    let m = out.at(-1);
    if (!m || m.key !== key) { m = { key, t: d.t, hours: 0, socW: 0, socH: 0, cons: {}, cost: null }; for (const f of F) m[f] = null; for (const id in d.cons) m.cons[id] = null; out.push(m); }
    m.hours += d.hours;
    for (const f of F) add(m, f, d[f]);
    for (const id in d.cons) add(m.cons, id, d.cons[id]);
    if (d.soc != null) { m.socW += d.soc * d.hours; m.socH += d.hours; }
    if (d.cost) {
      if (!m.cost) { m.cost = { cons: {} }; for (const f of CF) m.cost[f] = null; for (const id in d.cost.cons) m.cost.cons[id] = null; }
      for (const f of CF) add(m.cost, f, d.cost[f]);
      for (const id in d.cost.cons) add(m.cost.cons, id, d.cost.cons[id]);
    }
  }
  return out.map(({ socW, socH, ...m }) => ({ ...m, soc: socH ? socW / socH : null }));
}
