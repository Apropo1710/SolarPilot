// Reine Rechenfunktionen: Zeiträume, Preise, Kosten. Keine I/O, gut testbar.
const pad = n => String(n).padStart(2, '0');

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
export function rangeFor(range, date, tz) {
  const [y, m] = date.split('-').map(Number);
  let from, to, gran;
  if (range === 'day') { from = date; to = addDays(date, 1); gran = 'hour'; }
  else if (range === 'week') {
    const wd = (new Date(Date.UTC(...date.split('-').map((v, i) => i === 1 ? v - 1 : +v))).getUTCDay() + 6) % 7;
    from = addDays(date, -wd); to = addDays(from, 7); gran = 'day';
  } else if (range === 'month') { from = `${y}-${pad(m)}-01`; to = m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`; gran = 'day'; }
  else if (range === 'year') { from = `${y}-01-01`; to = `${y + 1}-01-01`; gran = 'month'; }
  else if (range === 'all') { from = '2022-01-01'; to = addDays(localDate(Date.now(), tz), 1); gran = 'month'; }
  else throw new Error('unbekannter Zeitraum');
  return { from, to, start: dayStart(from, tz), stop: dayStart(to, tz), gran };
}
export function bucketKey(ms, tz, gran) {
  if (gran === 'hour') return new Date(ms).toISOString();
  const d = localDate(ms, tz);
  return gran === 'day' ? d : gran === 'month' ? d.slice(0, 7) : d.slice(0, 4);
}
export function priceAt(prices, dateStr) {
  let p = null;
  for (const x of prices) { if (x.valid_from <= dateStr) p = x; else break; }
  return p;
}
const nz = v => (v == null || Number.isNaN(v) ? null : v);
const sum = a => { const v = a.filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) : null; };

// rows: Stundenwerte in kWh (W/1000) je Zeitpunkt: {t, v:{pv,house,import,export,charge,discharge,soc,c<id>}}
export function buildBuckets(hours, { prices, consumers, tz, gran }) {
  const groups = new Map();
  let unpriced = 0, restNegative = 0;
  for (const h of hours) {
    const date = localDate(h.t, tz);
    const price = priceAt(prices, date);
    const v = h.v;
    const out = { pv: nz(v.pv), house: nz(v.house), import: nz(v.import), export: nz(v.export), charge: nz(v.charge), discharge: nz(v.discharge), soc: nz(v.soc), cons: {} };
    for (const c of consumers) out.cons[c.id] = nz(v['c' + c.id]);
    let priced = null;
    if (out.house != null && out.import != null) {
      if (!price) unpriced++;
      else {
        const share = out.house > 0 ? Math.min(1, out.import / out.house) : 0;
        const buy = price.buy_ct / 100;
        priced = {
          gridCost: out.import * buy,
          feedRevenue: (out.export ?? 0) * price.feed_ct / 100,
          saving: Math.max(0, out.house - out.import) * buy,
          base: price.base_eur_month * 12 / 365 / 24,
          cons: {},
        };
        let known = 0;
        for (const c of consumers) { const k = out.cons[c.id]; if (k != null) { known += k; priced.cons[c.id] = k * share * buy; } }
        const rest = out.house - known;
        if (rest < 0) restNegative++;
        out.rest = Math.max(0, rest);
        priced.cons.rest = out.rest * share * buy;
      }
    }
    if (out.rest == null && out.house != null) out.rest = Math.max(0, out.house - sum(Object.values(out.cons)) );
    const key = bucketKey(h.t, tz, gran);
    if (!groups.has(key)) groups.set(key, { key, t: h.t, hours: [] });
    groups.get(key).hours.push({ ...out, priced });
  }
  const buckets = [...groups.values()].sort((a, b) => a.t - b.t).map(g => {
    const hs = g.hours;
    const b = { key: g.key, t: g.t, hours: hs.length };
    for (const f of ['pv', 'house', 'import', 'export', 'charge', 'discharge', 'rest']) b[f] = sum(hs.map(h => h[f]));
    const socs = hs.map(h => h.soc).filter(x => x != null);
    b.soc = socs.length ? socs.reduce((s, x) => s + x, 0) / socs.length : null;
    b.cons = {};
    for (const c of consumers) b.cons[c.id] = sum(hs.map(h => h.cons[c.id]));
    const ps = hs.map(h => h.priced).filter(Boolean);
    b.cost = ps.length ? {
      gridCost: sum(ps.map(p => p.gridCost)), base: sum(ps.map(p => p.base)), feedRevenue: sum(ps.map(p => p.feedRevenue)), saving: sum(ps.map(p => p.saving)),
      cons: Object.fromEntries([...consumers.map(c => c.id), 'rest'].map(id => [id, sum(ps.map(p => p.cons[id]))])),
    } : null;
    return b;
  });
  const totals = { unpricedHours: unpriced, restNegativeHours: restNegative, hours: hours.length };
  for (const f of ['pv', 'house', 'import', 'export', 'charge', 'discharge', 'rest']) totals[f] = sum(buckets.map(b => b[f]));
  totals.cons = Object.fromEntries(consumers.map(c => [c.id, sum(buckets.map(b => b.cons[c.id]))]));
  const cb = buckets.map(b => b.cost).filter(Boolean);
  totals.cost = cb.length ? {
    gridCost: sum(cb.map(c => c.gridCost)), base: sum(cb.map(c => c.base)), feedRevenue: sum(cb.map(c => c.feedRevenue)), saving: sum(cb.map(c => c.saving)),
    cons: Object.fromEntries([...consumers.map(c => c.id), 'rest'].map(id => [id, sum(cb.map(c => c.cons[id]))])),
  } : null;
  return { buckets, totals };
}
