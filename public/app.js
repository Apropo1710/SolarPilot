const $ = s => document.querySelector(s), main = $('#main'), tip = $('#tip');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 1) => v == null ? '–' : v.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = v => v == null ? '–' : v.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
let me = { admin: false }, timers = [], state = { range: 'day', mode: 'power', date: new Date().toLocaleDateString('sv-SE'), from: '', to: '' };

async function api(path, opt = {}) {
  const r = await fetch('/api' + path, { ...opt, headers: { 'Content-Type': 'application/json' }, body: opt.body ? JSON.stringify(opt.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/login') { me.admin = false; route(); throw new Error('Login nötig'); }
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const clearTimers = () => { timers.forEach(clearInterval); timers = []; };

// Letzte Antworten im Browser merken: jede Ansicht erscheint sofort mit dem letzten Stand, frische Daten folgen gleich danach.
const LS = 'sp:', LS_MAX = 40;
const cached = path => { try { return JSON.parse(localStorage.getItem(LS + path)); } catch { return null; } };
function remember(path, val) {
  try {
    const keys = (cached('keys') || []).filter(k => k !== path); keys.push(path);
    while (keys.length > LS_MAX) localStorage.removeItem(LS + keys.shift());
    localStorage.setItem(LS + path, JSON.stringify(val)); localStorage.setItem(LS + 'keys', JSON.stringify(keys));
  } catch { try { Object.keys(localStorage).filter(k => k.startsWith(LS)).forEach(k => localStorage.removeItem(k)); } catch { /* kein Speicher */ } }
}
async function show(paths, render, onError) {
  const g = gen, old = paths.map(cached);
  const shown = old.every(Boolean);
  if (shown) render(...old);
  try {
    const fresh = await Promise.all(paths.map(p => api(p))); if (g !== gen) return;
    paths.forEach((p, i) => remember(p, fresh[i]));
    if (!shown || JSON.stringify(fresh) !== JSON.stringify(old)) render(...fresh);
    // Solange die Historie aufgebaut wird, regelmäßig nachladen.
    if (fresh.some(f => f && f.building)) timers.push(setTimeout(() => { if (g === gen) show(paths, render, onError); }, 15000));
  } catch (e) { if (g === gen && !shown) onError(e); }
}
const building = r => r.building ? `<div class="warn">Die Historie wird gerade einmalig aufgebaut (${Math.round(r.building.progress * 100)} %). Bis dahin fehlen ältere Werte. Die Ansicht aktualisiert sich von selbst.</div>` : '';

// ---------- Diagramm: echte Pixelbreite, Einheit oben links, Tooltip per Maus/Touch ----------
let charts = [], gen = 0;
function niceMax(v) { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : f <= 8 ? 8 : 10) * p; }
// Zoom und Verschieben: el._win = sichtbarer Ausschnitt (Index a bis b). Lupe +/−, Ziehen im Diagramm, Laufleiste darunter.
function lineChart(el, o) {
  if (!el._o || el._o.labels.length !== o.labels.length || el._o.labels[0] !== o.labels[0] || el._o.labels.at(-1) !== o.labels.at(-1)) el._win = null;
  el._o = o;
  let raf = 0;
  const redraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };
  const draw = () => {
    const N = o.labels.length, minWin = Math.min(N, 6);
    let { a, b } = el._win || { a: 0, b: N - 1 };
    if (b - a + 1 < minWin) b = a + minWin - 1;
    if (b > N - 1) { a -= b - (N - 1); b = N - 1; } if (a < 0) { b -= a; a = 0; }
    a = Math.max(0, Math.round(a)); b = Math.min(N - 1, Math.round(b));
    el._win = a === 0 && b === N - 1 ? null : { a, b };
    const zoomed = !!el._win, labels = o.labels.slice(a, b + 1), unit = o.unit, n = labels.length;
    const series = o.series.filter(x => !hidden.has(x.name)).map(x => ({ ...x, values: x.values.slice(a, b + 1) }));
    const W = Math.max(280, el.clientWidth || 600), h = W < 520 ? 230 : 270, T = 24, B = 28, R = 26;
    const all = series.flatMap(s => s.values).filter(v => v != null);
    const max = niceMax(Math.max(0.0001, ...all)); let dec = 0; while (dec < 4 && Math.abs(Number((max / 4).toFixed(dec)) - max / 4) > 1e-9) dec++;
    const L = 16 + num(max, dec).length * 7.5;
    const x = i => L + (n < 2 ? 0 : i / (n - 1) * (W - L - R)), y = v => h - B - v / max * (h - B - T);
    let g = `<text x="${L - 6}" y="12" fill="#8b95b3" font-size="12" text-anchor="end">${esc(unit)}</text>`;
    for (let i = 0; i <= 4; i++) { const yy = y(max * i / 4); g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#232c47"/><text x="${L - 6}" y="${yy + 4}" fill="#8b95b3" font-size="12" text-anchor="end">${num(max * i / 4, dec)}</text>`; }
    const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - L - R) / 62))));
    labels.forEach((l, i) => { if (i % step === 0) g += `<text x="${x(i)}" y="${h - 8}" fill="#8b95b3" font-size="12" text-anchor="middle">${esc(l)}</text>`; });
    for (const s of series) {
      let d = '', pen = false;
      s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
      if (s.area && d) g += `<path d="${d}L${x(n - 1)} ${y(0)}L${x(0)} ${y(0)}Z" fill="${s.color}" opacity=".13"/>`;
      g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linejoin="round"/>`;
      if (n === 1) s.values.forEach((v, i) => { if (v != null) g += `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${s.color}"/>`; });
    }
    const tools = N > minWin ? `<div class="zt"><button data-z="in" title="Vergrößern">＋</button><button data-z="out" title="Verkleinern"${zoomed ? '' : ' disabled'}>−</button><button data-z="all" title="Alles zeigen"${zoomed ? '' : ' disabled'}>Alles</button></div>` : '';
    const bar = zoomed ? `<div class="zb"><div class="zth" style="left:${a / N * 100}%;width:${n / N * 100}%"></div></div>` : '';
    el.innerHTML = `${tools}<svg viewBox="0 0 ${W} ${h}" width="${W}" height="${h}"${zoomed ? ' class="pan"' : ''}>${g}</svg>${bar}`;
    const svg = el.querySelector('svg'), pw = W - L - R;
    const zoom = f => { const c = (a + b) / 2, half = Math.max(minWin, (b - a + 1) * f) / 2; el._win = f === 0 ? null : { a: c - half + 0.5, b: c + half - 0.5 }; draw(); };
    el.querySelectorAll('[data-z]').forEach(btn => btn.onclick = () => zoom({ in: 0.5, out: 2, all: 0 }[btn.dataset.z]));
    const show = e => {
      const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width;
      const i = Math.max(0, Math.min(n - 1, Math.round((px - L) / pw * (n - 1))));
      tip.textContent = labels[i] + '\n' + series.map(s => `${s.name}: ${s.values[i] == null ? '–' : num(s.values[i], 2)} ${unit}`).join('\n');
      tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 12, innerWidth - 200) + 'px'; tip.style.top = Math.max(8, e.clientY - 60) + 'px';
    };
    // Ziehen verschiebt den Ausschnitt (im Diagramm nach links/rechts, oder am Balken der Laufleiste).
    const dragger = (target, perPx) => {
      target.addEventListener('pointerdown', e => {
        if (!el._win) return;
        const x0 = e.clientX, a0 = a, b0 = b, k = perPx(); target.setPointerCapture(e.pointerId);
        const move = ev => { const d = (ev.clientX - x0) * k; el._win = { a: a0 + d, b: b0 + d }; redraw(); };
        const up = () => { target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up); };
        target.addEventListener('pointermove', move); target.addEventListener('pointerup', up); target.addEventListener('pointercancel', up);
      });
    };
    svg.addEventListener('pointermove', show); svg.addEventListener('pointerdown', show);
    svg.addEventListener('pointerleave', () => tip.style.display = 'none');
    if (zoomed) {
      dragger(svg, () => -(n - 1) / (svg.getBoundingClientRect().width * pw / W));
      const th = el.querySelector('.zth'); dragger(th, () => N / el.querySelector('.zb').getBoundingClientRect().width);
      el.querySelector('.zb').addEventListener('pointerdown', e => { if (e.target !== e.currentTarget) return; const r = e.currentTarget.getBoundingClientRect(), c = (e.clientX - r.left) / r.width * N, half = n / 2; el._win = { a: c - half, b: c + half - 1 }; draw(); });
    }
  };
  el._draw = draw; if (!charts.includes(el)) charts.push(el); draw();
}
let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => charts.forEach(el => el.isConnected && el._draw()), 150); });
// Legende zum Antippen: Linie aus- und einblenden. Gilt für alle Diagramme und bleibt im Browser gespeichert.
const hidden = new Set((() => { try { return JSON.parse(localStorage.getItem('spHidden')) || []; } catch { return []; } })());
const legend = s => `<div class="muted lg">${s.map(x => `<button class="lgb${hidden.has(x.name) ? ' off' : ''}" data-n="${esc(x.name)}" title="Antippen zum Aus- oder Einblenden"><span class="dot" style="background:${x.color}"></span>${esc(x.name)}</button>`).join('')}<span class="hint">Antippen blendet aus</span></div>`;
main.addEventListener('click', e => {
  const b = e.target.closest('.lgb'); if (!b) return;
  const n = b.dataset.n; hidden.has(n) ? hidden.delete(n) : hidden.add(n);
  try { localStorage.setItem('spHidden', JSON.stringify([...hidden])); } catch { /* egal */ }
  main.querySelectorAll('.lgb').forEach(x => { if (x.dataset.n === n) x.classList.toggle('off', hidden.has(n)); });
  charts.forEach(el => el.isConnected && el._draw());
});
const flash = (el, msg, ms = 3000) => { el.textContent = msg; clearTimeout(el._t); el._t = setTimeout(() => el.textContent = '', ms); };
function modeBar(onChange) {
  const el = document.createElement('div'); el.className = 'seg';
  el.innerHTML = `<button data-m="power" class="${state.mode === 'power' ? 'on' : ''}">${state.range === 'day' ? 'Leistung' : 'Energie'}</button><button data-m="cost" class="${state.mode === 'cost' ? 'on' : ''}">Kosten</button>`;
  el.onclick = e => { const b = e.target.closest('button'); if (b) { state.mode = b.dataset.m; onChange(); } };
  return el;
}

// ---------- Zeitraum-Auswahl ----------
// Zeitraum oder Modus wechseln: nur Knöpfe und Diagramm laden neu, Kacheln und Energiefluss bleiben stehen.
// Das alte Diagramm bleibt (leicht abgedunkelt) sichtbar, bis das neue fertig ist.
let rangeSeq = 0;
function rangeView(render, onError) {
  const load = () => {
    const my = ++rangeSeq, box = $('#ch'); if (box) box.classList.add('busy');
    show([rangePath()], (...a) => { if (my !== rangeSeq) return; $('#ch')?.classList.remove('busy'); render(...a); }, e => { if (my === rangeSeq) { $('#ch')?.classList.remove('busy'); onError(e); } });
  };
  const refresh = () => { $('#pk').replaceChildren(picker(refresh)); $('#mb').replaceChildren(modeBar(refresh)); load(); };
  refresh();
}
function shiftDate(date, range, dir) {
  const d = new Date(date + 'T12:00:00');
  if (range === 'day') d.setDate(d.getDate() + dir); else if (range === 'week') d.setDate(d.getDate() + 7 * dir);
  else if (range === 'month') d.setMonth(d.getMonth() + dir); else if (range === 'year') d.setFullYear(d.getFullYear() + dir);
  return d.toLocaleDateString('sv-SE');
}
function title(r) {
  const d = new Date(r.from + 'T12:00:00'), f = o => d.toLocaleDateString('de-DE', o);
  if (r.range === 'custom') { const e = new Date(addDay(r.to, -1) + 'T12:00:00'), o = { day: 'numeric', month: 'long', year: 'numeric' }; return f(o) + ' bis ' + e.toLocaleDateString('de-DE', o); }
  return { day: f({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), week: 'Woche ab ' + f({ day: 'numeric', month: 'long', year: 'numeric' }), month: f({ month: 'long', year: 'numeric' }), year: f({ year: 'numeric' }), all: 'Gesamt seit 2022' }[r.range];
}
const addDay = (d, n) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toLocaleDateString('sv-SE'); };
const rangePath = () => state.range === 'custom' ? `/range?range=custom&date=${state.from}&to=${state.to}` : `/range?range=${state.range}&date=${state.date}`;
function picker(onChange) {
  const names = { day: 'Tag', week: 'Woche', month: 'Monat', year: 'Jahr', all: 'Gesamt', custom: 'Zeitraum' };
  if (!state.to) { state.to = new Date().toLocaleDateString('sv-SE'); state.from = addDay(state.to, -29); }
  const el = document.createElement('div'); el.className = 'seg';
  el.innerHTML = Object.entries(names).map(([k, v]) => `<button data-r="${k}" class="${state.range === k ? 'on' : ''}">${v}</button>`).join('') + '<span class="sp"></span>'
    + (state.range === 'custom'
      ? `<label class="muted dr">von <input type="date" id="dFrom" value="${state.from}" min="2022-01-01"></label><label class="muted dr">bis <input type="date" id="dTo" value="${state.to}" min="2022-01-01"></label>`
      : '<button data-d="-1">‹</button><button data-d="0">Heute</button><button data-d="1">›</button>');
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.r) state.range = b.dataset.r;
    else if (b.dataset.d === '0') state.date = new Date().toLocaleDateString('sv-SE');
    else state.date = shiftDate(state.date, state.range, +b.dataset.d);
    onChange();
  };
  el.onchange = e => {
    if (e.target.id === 'dFrom' && e.target.value) state.from = e.target.value;
    if (e.target.id === 'dTo' && e.target.value) state.to = e.target.value;
    if (state.to < state.from) [state.from, state.to] = [state.to, state.from];
    onChange();
  };
  return el;
}
function label(b, gran, multi) {
  const d = new Date(gran === 'hour' ? b.key : gran === 'month' ? b.key + '-01T12:00' : gran === 'year' ? b.key + '-01-01T12:00' : b.key + 'T12:00');
  return gran === 'hour' ? (multi ? d.toLocaleDateString('de-DE', { weekday: 'short' }) + ' ' : '') + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : gran === 'day' ? d.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' }) : d.toLocaleDateString('de-DE', { month: 'short', year: '2-digit' });
}

// ---------- Ansichten ----------
const pct = v => v == null || !isFinite(v) ? '–' : num(Math.max(0, Math.min(100, v)), 0) + ' %';
const tile = (k, v, u = '', c = '') => `<div class="card"><div class="k">${k}</div><div class="v"${c ? ` style="color:${c}"` : ''}>${v} <small>${u}</small></div></div>`;
const noData = '<div class="muted" style="padding:30px 0">Keine Daten in diesem Zeitraum.</div>';
const chartTitle = (isH, cost) => cost ? 'Kosten in € (ohne Grundpreis)' : isH ? 'Leistung in kW (Stundenmittel)' : 'Energie in kWh';

async function viewHome() {
  const g = gen;
  main.innerHTML = `<div class="grid" id="tiles"></div><div class="card"><div class="k">Energiefluss</div><div id="flow"></div></div><div class="card"><div id="pk"></div><div id="mb"></div><div id="ttl" class="k" style="margin:4px 0"></div><div class="k" id="ct" style="margin:2px 0 6px"></div><div id="ch"></div><div id="lg"></div><div id="msg"></div></div><div class="grid" id="sums"></div>`;
  const liveTick = async () => {
    try {
      const { values: v, ageSec } = await api('/live'); if (g !== gen) return; const kw = k => v[k] == null ? null : v[k] / 1000;
      const pv = kw('pv'), house = kw('house'), imp = kw('import'), exp = kw('export'), ch = kw('charge'), dis = kw('discharge');
      const bat = ch != null || dis != null ? (ch || 0) - (dis || 0) : null, net = imp != null || exp != null ? (imp || 0) - (exp || 0) : null;
      $('#tiles').innerHTML = tile('Erzeugung', num(pv, 2), 'kW', 'var(--pv)') + tile('Hausverbrauch', num(house, 2), 'kW', 'var(--house)')
        + tile('Akku', v.soc == null ? '–' : num(v.soc, 0), `% ${bat == null ? '' : bat > 0.02 ? '· lädt ' + num(bat, 2) + ' kW' : bat < -0.02 ? '· entlädt ' + num(-bat, 2) + ' kW' : ''}`, 'var(--bat)')
        + tile('Netz', num(net == null ? null : Math.abs(net), 2), `kW ${net == null ? '' : net > 0.02 ? 'Bezug' : net < -0.02 ? 'Einspeisung' : ''}`, net > 0 ? 'var(--grid)' : 'var(--feed)');
      $('#flow').innerHTML = flow({ pv, house, bat, net, soc: v.soc }) + (ageSec == null ? '<div class="warn">Keine Live-Werte der letzten 30 Minuten.</div>' : `<div class="muted">Stand vor ${ageSec} s. Aufteilung: Erzeugung zuerst ins Haus, dann in den Akku, der Rest ins Netz.</div>`);
    } catch (e) { $('#tiles').innerHTML = `<div class="err">Live-Werte: ${esc(e.message)}</div>`; }
  };
  liveTick(); timers.push(setInterval(liveTick, 10000));
  rangeView(r => {
    $('#ttl').textContent = title(r);
    const bs = r.buckets, labels = bs.map(b => label(b, r.gran, r.range === 'custom')), isH = r.gran === 'hour', cost = state.mode === 'cost';
    $('#ct').textContent = chartTitle(isH, cost);
    const S = cost
      ? [{ name: 'Netzkosten', color: '#f87171', values: bs.map(b => b.cost?.gridCost ?? null) }, { name: 'Einspeisevergütung', color: '#a78bfa', values: bs.map(b => b.cost?.feedRevenue ?? null) }, { name: 'Ersparnis', color: '#34d399', values: bs.map(b => b.cost?.saving ?? null), area: true }]
      : [{ name: 'Erzeugung', color: '#fbbf24', values: bs.map(b => b.pv), area: true }, { name: 'Verbrauch', color: '#60a5fa', values: bs.map(b => b.house) }, { name: 'Netzbezug', color: '#f87171', values: bs.map(b => b.import) }, { name: 'Einspeisung', color: '#a78bfa', values: bs.map(b => b.export) }];
    if (!bs.length) $('#ch').innerHTML = noData; else lineChart($('#ch'), { labels, series: S, unit: cost ? '€' : isH ? 'kW' : 'kWh' });
    $('#lg').innerHTML = legend(S);
    const t = r.totals, c = t.cost;
    $('#sums').innerHTML = tile('Erzeugung', num(t.pv), 'kWh') + tile('Verbrauch', num(t.house), 'kWh') + tile('Netzbezug', num(t.import), 'kWh') + tile('Einspeisung', num(t.export), 'kWh')
      + tile('Autarkie', pct(t.house ? (t.house - t.import) / t.house * 100 : null)) + tile('Eigenverbrauch', pct(t.pv ? (t.pv - t.export) / t.pv * 100 : null))
      + (c ? tile('Netzkosten', eur(c.gridCost)) + tile('Grundpreis', eur(c.base)) + tile('Einspeisevergütung', eur(c.feedRevenue)) + tile('Ersparnis durch Eigenverbrauch', eur(c.saving)) : '');
    $('#msg').innerHTML = building(r) + (t.unpricedHours ? `<div class="warn">Für ${t.unpricedHours} Stunden gibt es keinen gültigen Preis, deshalb fehlen dort die Kosten. Preise unter „Einstellungen“ eintragen.</div>` : '');
  }, e => { $('#ch').innerHTML = `<div class="err">${esc(e.message)}</div>`; });
}
// Energiefluss nach Bilanz: Standardregel wie bei Solar-Systemen üblich. Erzeugung geht zuerst ins Haus, dann in den Akku, der Rest ins Netz.
// Der Bedarf des Hauses kommt danach aus dem Akku, dann aus dem Netz. Die Messwerte allein sagen nicht, wer wen versorgt, deshalb ist das eine Annahme.
function flows({ pv, house, bat, net }) {
  const z = v => Math.max(0, v || 0);
  const p = z(pv), h = z(house), c = z(bat), d = z(-bat), i = z(net), e = z(-net);
  const pvHouse = Math.min(p, h), pvLeft = p - pvHouse, pvBat = Math.min(pvLeft, c), pvGrid = Math.min(pvLeft - pvBat, e);
  const need = h - pvHouse, batHouse = Math.min(d, need), gridHouse = Math.min(i, need - batHouse);
  return { pvHouse, pvBat, pvGrid, batHouse, gridHouse, gridBat: Math.max(0, Math.min(i - gridHouse, c - pvBat)), batGrid: Math.max(0, Math.min(d - batHouse, e - pvGrid)) };
}
function flow({ pv, house, bat, net, soc }) {
  const f = flows({ pv, house, bat, net }), on = v => v > 0.02;
  const C = { pv: '#fbbf24', grid: '#f87171', bat: '#34d399' };
  const line = (d, c, v, dur, lx, ly) => `<path d="${d}" stroke="${c}" ${on(v) ? `stroke-dasharray="2 9"><animate attributeName="stroke-dashoffset" to="-110" dur="${dur}s" repeatCount="indefinite"/>` : 'opacity=".2">'}</path>${on(v) ? `<text x="${lx}" y="${ly}" fill="${c}" font-size="11" text-anchor="middle" stroke="none">${num(v, 2)}</text>` : ''}`;
  const node = (cx, cy, c, name, val) => `<circle cx="${cx}" cy="${cy}" r="38" fill="#10172b" stroke="${c}" stroke-width="2"/><text x="${cx}" y="${cy - 2}" fill="#e8ecf8" font-size="15" text-anchor="middle">${name}</text><text x="${cx}" y="${cy + 14}" fill="${c}" font-size="14" text-anchor="middle">${val}</text>`;
  const k = v => v == null ? '–' : num(Math.abs(v), 2) + ' kW';
  return `<svg viewBox="0 0 480 300"><g fill="none" stroke-width="3" stroke-linecap="round">
    ${line('M222 78L98 172', C.pv, f.pvHouse, 2.2, 148, 118)}${line('M240 85V165', C.pv, f.pvBat, 2.2, 258, 128)}${line('M258 78L382 172', C.pv, f.pvGrid, 2.2, 332, 118)}
    ${line('M200 205H122', C.bat, f.batHouse, 2.6, 160, 197)}${line('M360 205H280', C.grid, f.gridBat, 2.6, 320, 197)}${line('M280 205H360', C.bat, f.batGrid, 2.6, 320, 197)}
    ${line('M384 238Q240 300 96 238', C.grid, f.gridHouse, 3, 240, 282)}</g>
    ${node(240, 45, C.pv, 'PV', k(pv))}${node(80, 205, '#60a5fa', 'Haus', k(house))}${node(240, 205, C.bat, soc == null ? 'Akku' : 'Akku ' + num(soc, 0) + ' %', k(bat))}${node(400, 205, net > 0 ? C.grid : '#a78bfa', 'Netz', k(net))}</svg>`;
}


function viewConsumers() {
  main.innerHTML = `<div class="card"><div id="pk"></div><div id="mb"></div><div id="ttl" class="k" style="margin:4px 0"></div><div class="k" id="ct" style="margin:2px 0 6px"></div><div id="ch"></div><div id="lg"></div></div><div class="card tbl" id="tb"></div><div id="msg"></div>`;
  rangeView(r => {
    $('#ttl').textContent = title(r);
    const cost = state.mode === 'cost', isH = r.gran === 'hour';
    $('#ct').textContent = cost ? 'Netzkosten je Verbraucher in €' : chartTitle(isH, false);
    const cs = [...r.consumers.map(c => ({ id: c.id, name: c.name, color: c.color })), { id: 'rest', name: 'Rest vom Haus', color: '#8b95b3' }];
    const val = (b, id) => cost ? (b.cost?.cons?.[id] ?? null) : id === 'rest' ? b.rest : b.cons[id];
    const S = cs.map(c => ({ name: c.name, color: c.color, values: r.buckets.map(b => val(b, c.id)) }));
    if (r.buckets.length) lineChart($('#ch'), { labels: r.buckets.map(b => label(b, r.gran, r.range === 'custom')), series: S, unit: cost ? '€' : isH ? 'kW' : 'kWh' }); else $('#ch').innerHTML = noData;
    $('#lg').innerHTML = legend(S);
    const t = r.totals, tc = t.cost?.cons || {};
    $('#tb').innerHTML = `<table><tr><th>Verbraucher</th><th class="n">kWh</th><th class="n">Anteil</th><th class="n">Netzkosten</th></tr>${cs.map(c => { const k = c.id === 'rest' ? t.rest : t.cons[c.id]; return `<tr><td><span class="dot" style="background:${c.color}"></span>${esc(c.name)}</td><td class="n">${num(k)}</td><td class="n">${t.house ? num((k ?? 0) / t.house * 100, 0) + ' %' : '–'}</td><td class="n">${eur(tc[c.id])}</td></tr>`; }).join('')}
      <tr><td><b>Haus gesamt</b></td><td class="n"><b>${num(t.house)}</b></td><td></td><td class="n"><b>${eur(t.cost?.gridCost)}</b></td></tr></table>`;
    let m = building(r) + '<div class="muted">Netzkosten je Verbraucher: Der Netzanteil jeder Stunde (Bezug geteilt durch Hausverbrauch) wird anteilig verteilt, bewertet mit dem damals gültigen Preis. Grundpreis ist nicht enthalten.</div>';
    if (t.unpricedHours) m += `<div class="warn">Für ${t.unpricedHours} Stunden fehlt ein gültiger Preis, dort sind keine Kosten berechnet.</div>`;
    $('#msg').innerHTML = m;
  }, e => { $('#tb').innerHTML = `<div class="err">${esc(e.message)}</div>`; });
}

function viewFinance() {
  main.innerHTML = `<div class="grid" id="t1"></div><div class="grid" id="t2"></div><div class="card"><div class="k">Kumulierter Nutzen in € seit Beginn der Daten</div><div id="ch" style="margin-top:6px"></div><div id="lg"></div></div><div id="msg"></div>`;
  $('#ch').innerHTML = '<div class="muted" style="padding:20px 0">Lade Daten …</div>';
  show(['/range?range=all', '/settings'], (r, st) => {
    const bs = r.buckets, t = r.totals, c = t.cost;
    if (!c) { $('#msg').innerHTML = '<div class="warn">Noch keine Kosten berechenbar: Bitte unter „Einstellungen“ Preise eintragen.</div>'; return; }
    const benefit = b => b.cost ? (b.cost.saving ?? 0) + (b.cost.feedRevenue ?? 0) : 0, total = (c.saving ?? 0) + (c.feedRevenue ?? 0);
    $('#t1').innerHTML = tile('Nutzen gesamt', eur(total), '', 'var(--bat)') + tile('Ersparnis (Eigenverbrauch)', eur(c.saving)) + tile('Einspeisevergütung', eur(c.feedRevenue)) + tile('Netzkosten (Arbeitspreis)', eur(c.gridCost)) + tile('Grundpreis', eur(c.base));
    let cum = 0; const cumV = bs.map(b => cum += benefit(b));
    const S = [{ name: 'Nutzen kumuliert', color: '#34d399', values: cumV, area: true }];
    if (st.invest_eur) {
      S.push({ name: 'Anschaffungskosten', color: '#8b95b3', values: bs.map(() => st.invest_eur) });
      const last12 = bs.slice(-13, -1).reduce((s, b) => s + benefit(b), 0), rest = st.invest_eur - total;
      $('#t2').innerHTML = tile('Amortisiert', pct(total / st.invest_eur * 100), '', 'var(--pv)') + tile('Noch offen', eur(Math.max(0, rest)))
        + tile('Prognose', rest <= 0 ? 'erreicht' : last12 > 0 ? num(rest / last12, 1) : '–', rest <= 0 || last12 <= 0 ? '' : 'Jahre bis Amortisation (nach Nutzen der letzten 12 Monate)');
    } else $('#t2').innerHTML = '<div class="card muted">Für die Amortisation trage unter „Einstellungen“ die Anschaffungskosten deiner Anlage ein.</div>';
    lineChart($('#ch'), { labels: bs.map(b => label(b, 'month')), series: S, unit: '€' });
    $('#lg').innerHTML = legend(S);
    let m = building(r) + '<div class="muted">Nutzen = Ersparnis durch Eigenverbrauch (selbst genutzte kWh mal damaliger Bezugspreis) plus Einspeisevergütung. Der Grundpreis fällt auch ohne Anlage an und zählt nicht mit.</div>';
    if (t.unpricedHours) m += `<div class="warn">Für ${t.unpricedHours} Stunden fehlt ein gültiger Preis, dort ist kein Nutzen berechnet.</div>`;
    $('#msg').innerHTML = m;
  }, e => { $('#t1').innerHTML = `<div class="err">${esc(e.message)}</div>`; });
}

const CCOL = ['#f59e0b', '#22d3ee', '#f472b6', '#a3e635', '#fb923c', '#c084fc', '#2dd4bf', '#facc15'];
const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'], PAL = ['#8b95b3', '#a78bfa', '#60a5fa', '#34d399', '#fbbf24', '#f87171', '#22d3ee'];
let cmp = 'pv', ymode = 'full';
// Jahresvergleich als Tabelle. Beste Werte werden nur unter Jahren mit vollständigem Zeitraum hervorgehoben,
// damit das laufende Jahr und das Teiljahr 2022 (Anlage seit April) nicht automatisch schlecht aussehen.
function yearTable(r) {
  const el = $('#ytab'); if (!el) return;
  const now = new Date(), cy = now.getFullYear(), done = now.getMonth(); // done = Zahl abgeschlossener Monate im laufenden Jahr
  const mode = ymode === 'same' && done > 0 ? 'same' : 'full';
  const years = [...new Set(r.buckets.map(b => +b.key.slice(0, 4)))].sort();
  const add = (a, v) => v == null ? a : (a ?? 0) + v;
  const cols = years.map(y => {
    const win = mode === 'same' ? done : y === cy ? now.getMonth() + 1 : 12, bs = r.buckets.filter(b => +b.key.slice(0, 4) === y && +b.key.slice(5) <= win);
    const first = bs.length ? +bs[0].key.slice(5) : 1, t = {};
    for (const b of bs) for (const [k, v] of [['pv', b.pv], ['house', b.house], ['import', b.import], ['export', b.export], ['grid', b.cost?.gridCost], ['feed', b.cost?.feedRevenue], ['saving', b.cost?.saving]]) t[k] = add(t[k], v);
    t.self = t.house ? (t.house - (t.import ?? 0)) / t.house * 100 : null; t.own = t.pv ? (t.pv - (t.export ?? 0)) / t.pv * 100 : null;
    t.benefit = t.saving == null && t.feed == null ? null : (t.saving ?? 0) + (t.feed ?? 0);
    const partialNow = y === cy && mode === 'full';
    const note = partialNow ? `bisher (bis ${MONTHS[now.getMonth()]})` : first > 1 ? `ab ${MONTHS[first - 1]}` : bs.length < win ? 'unvollständig' : '';
    return { y, t, note, complete: !note && bs.length > 0, partialNow };
  });
  const rows = [['Erzeugung', 'pv', v => num(v, 0) + ' kWh', 'max'], ['Verbrauch', 'house', v => num(v, 0) + ' kWh', null], ['Netzbezug', 'import', v => num(v, 0) + ' kWh', 'min'], ['Einspeisung', 'export', v => num(v, 0) + ' kWh', 'max'],
    ['Autarkie', 'self', v => pct(v), 'max'], ['Eigenverbrauch', 'own', v => pct(v), 'max'], ['Netzkosten', 'grid', eur, 'min'], ['Einspeisevergütung', 'feed', eur, 'max'], ['Ersparnis durch Eigenverbrauch', 'saving', eur, 'max'], ['Nutzen gesamt', 'benefit', eur, 'max']];
  const full = cols.filter(c => c.complete);
  const best = (k, dir) => { const v = full.map(c => c.t[k]).filter(x => x != null); return dir && v.length > 1 ? (dir === 'max' ? Math.max(...v) : Math.min(...v)) : null; };
  // Laufendes Jahr schon vor Jahresende grün, wenn es bei "mehr ist besser" die besten ganzen Jahre bereits übertrifft.
  const early = (k, dir, c, v) => c.partialNow && dir === 'max' && v != null && full.length > 0 && v > Math.max(...full.map(x => x.t[k]).filter(x => x != null)) && ['pv', 'export', 'feed', 'saving', 'benefit'].includes(k);
  const label = mode === 'same' ? `Jan bis ${MONTHS[done - 1]}` : 'ganze Jahre';
  el.innerHTML = `<div class="seg"><div class="k" style="margin-right:8px">Jahre im Vergleich</div><button data-y="full" class="${mode === 'full' ? 'on' : ''}">Ganze Jahre</button>${done > 0 ? `<button data-y="same" class="${mode === 'same' ? 'on' : ''}">Gleicher Zeitraum (Jan bis ${MONTHS[done - 1]})</button>` : ''}</div>
    <table><tr><th></th>${cols.map(c => `<th class="n">${c.y}${c.note ? `<br><span class="muted">${c.note}</span>` : ''}</th>`).join('')}</tr>
    ${rows.map(([n, k, f, dir]) => { const b = best(k, dir); return `<tr><td>${n}</td>${cols.map(c => { const v = c.t[k]; return `<td class="n${(b != null && c.complete && v === b) || early(k, dir, c, v) ? ' best' : ''}">${v == null ? '–' : f(v)}</td>`; }).join('')}</tr>`; }).join('')}</table>
    <div class="muted" style="margin-top:6px">Grün = bestes Jahr (${label}), nur unter Jahren mit vollständigem Zeitraum. Das laufende Jahr wird bei Erzeugung, Einspeisung, Vergütung, Ersparnis und Nutzen schon grün, sobald es alle ganzen Vorjahre übertrifft. Kosten mit den damals gültigen Preisen gerechnet, ohne Grundpreis.</div>`;
  el.querySelector('.seg').onclick = e => { const b = e.target.closest('button'); if (b) { ymode = b.dataset.y; yearTable(r); } };
}
function viewCompare() {
  main.innerHTML = `<div class="card"><div class="seg" id="mt"></div><div class="k" id="ct" style="margin:6px 0"></div><div id="ch"></div><div id="lg"></div></div><div class="card tbl" id="ytab"></div><div class="card tbl" id="rec"></div>`;
  const M = { pv: ['Erzeugung', 'kWh', b => b.pv], house: ['Verbrauch', 'kWh', b => b.house], import: ['Netzbezug', 'kWh', b => b.import], export: ['Einspeisung', 'kWh', b => b.export], saving: ['Ersparnis', '€', b => b.cost?.saving ?? null] };
  $('#mt').innerHTML = Object.entries(M).map(([k, v]) => `<button data-k="${k}" class="${cmp === k ? 'on' : ''}">${v[0]}</button>`).join('');
  $('#mt').onclick = e => { const b = e.target.closest('button'); if (b) { cmp = b.dataset.k; viewCompare(); } };
  $('#ch').innerHTML = '<div class="muted" style="padding:20px 0">Lade Daten …</div>';
  show(['/range?range=all', '/records'], (r, rec) => {
    const [name, unit, f] = M[cmp], years = [...new Set(r.buckets.map(b => b.key.slice(0, 4)))];
    $('#ct').textContent = `${name} je Monat in ${unit}, ein Jahr pro Linie`;
    const S = years.map((y, i) => ({ name: y, color: PAL[(PAL.length - years.length + i + PAL.length) % PAL.length], values: MONTHS.map((_, m) => { const b = r.buckets.find(x => x.key === `${y}-${String(m + 1).padStart(2, '0')}`); return b ? f(b) : null; }) }));
    lineChart($('#ch'), { labels: MONTHS, series: S, unit }); $('#lg').innerHTML = legend(S);
    yearTable(r);
    const d = k => new Date(k + 'T12:00').toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' }), mo = k => new Date(k + '-01T12:00').toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
    const row = (l, x, fmt) => x ? `<tr><td>${l}</td><td>${fmt(x.key)}</td><td class="n">${num(x.v)} kWh</td></tr>` : '';
    $('#rec').innerHTML = `<div class="k" style="margin-bottom:6px">Rekorde</div><table>${row('Bester Erzeugungstag', rec.day.pv, d)}${row('Höchster Verbrauch an einem Tag', rec.day.house, d)}${row('Höchster Netzbezug an einem Tag', rec.day.import, d)}${row('Höchste Einspeisung an einem Tag', rec.day.export, d)}${row('Bester Erzeugungsmonat', rec.month.pv, mo)}${row('Höchster Verbrauch in einem Monat', rec.month.house, mo)}</table><div class="muted" style="margin-top:6px">Nur vollständige Tage und Monate.</div>${building(r)}`;
  }, e => { $('#ch').innerHTML = `<div class="err">${esc(e.message)}</div>`; });
}

async function viewAdmin() {
  const g = gen;
  if (!me.admin) return viewLogin();
  const [prices, cons, st, cn] = await Promise.all([api('/prices'), api('/consumers'), api('/settings'), api('/connection')]); if (g !== gen) return;
  main.innerHTML = `<div class="card tbl"><div class="k">Preis-Zeiträume</div><p class="muted">Jede Stunde wird mit dem Preis gerechnet, der an diesem Tag gültig war. Ein Eintrag gilt, bis ein neuerer beginnt. Preise brutto eintragen (inklusive 19 % USt), so wie sie ein Privatkunde zahlt. Eventuelle Stromsteuer zum Arbeitspreis dazurechnen.</p>
    <table id="pt"><tr><th>Gültig ab</th><th>Bezug ct/kWh</th><th>Grundpreis €/Monat</th><th></th></tr></table>
    <p><label class="muted"><input type="checkbox" id="net" style="width:auto;min-width:0"> Die eingegebenen Werte sind netto (19 % USt wird beim Speichern aufgeschlagen)</label></p>
    <p class="row"><button class="btn g" id="addP">+ Zeitraum</button><button class="btn" id="saveP">Speichern</button><span id="mP" class="muted"></span></p></div>
    <div class="card tbl"><div class="k">Allgemein</div><table><tr><td>Einspeisevergütung ct/kWh</td><td><input id="feed" inputmode="decimal" value="${st.feed_ct}"></td></tr><tr><td>Anschaffungskosten der Anlage € (optional, für die Amortisation)</td><td><input id="inv" inputmode="decimal" value="${st.invest_eur ?? ''}"></td></tr></table>
    <p class="row"><button class="btn" id="saveS">Speichern</button><span id="mS" class="muted"></span></p></div>
    <div class="card tbl"><div class="k">Verbraucher</div><p class="muted">Shelly-Steckdosen: <b>„Shelly-Steckdosen automatisch hinzufügen“</b> drücken. Alle neuen Steckdosen erscheinen dann in der Liste. Namen und Farben bei Bedarf anpassen, danach <b>„Speichern“</b>. Ohne Speichern wird nichts übernommen. „Rest vom Haus“ wird automatisch berechnet.</p>
    <table id="ct"><tr><th>Name</th><th>Measurement</th><th>Feld</th><th>Farbe</th><th></th></tr></table>
    <p class="row"><button class="btn g" id="addC">+ Verbraucher von Hand</button><button class="btn g" id="disc">Shelly-Steckdosen automatisch hinzufügen</button><button class="btn" id="saveC">Speichern</button><span id="mC" class="muted"></span></p></div>
    <div class="card tbl"><div class="k">Zugang und Datenquelle</div><p class="muted">Hier stehen die Zugangsdaten zur InfluxDB. Sie werden in SolarPilot gespeichert (nicht mehr im Compose-Projekt). Den Token zeigt SolarPilot nie an; Feld leer lassen = bisherigen Token behalten. Adresse nur ändern, wenn sich die InfluxDB selbst geändert hat (gleiche Daten).</p>
    <table><tr><td>InfluxDB-Adresse</td><td><input id="cUrl" value="${esc(cn.url)}" autocapitalize="off"></td></tr><tr><td>Organisation</td><td><input id="cOrg" value="${esc(cn.org)}" autocapitalize="off"></td></tr><tr><td>Bucket</td><td><input id="cBkt" value="${esc(cn.bucket)}" autocapitalize="off"></td></tr><tr><td>Token</td><td><input id="cTok" type="password" autocomplete="off" placeholder="${cn.tokenSet ? 'gespeichert, leer lassen zum Behalten' : 'noch kein Token'}"></td></tr></table>
    <p class="row"><button class="btn" id="saveN">Speichern und testen</button><span id="mN" class="muted"></span></p>
    <div class="k" style="margin-top:14px">Passwort ändern</div>
    <table><tr><td>Aktuelles Passwort</td><td><input id="pOld" type="password" autocomplete="current-password"></td></tr><tr><td>Neues Passwort (mind. 6 Zeichen)</td><td><input id="pNew" type="password" autocomplete="new-password"></td></tr></table>
    <p class="row"><button class="btn" id="savePw">Passwort ändern</button><span id="mW" class="muted"></span></p></div>
    <div class="card" id="upd"><div class="k">Update</div><p class="muted">Lade …</p></div>
    <div class="card"><div class="k">Datenquelle prüfen</div><p class="muted">Nur zur Fehlersuche: zeigt, welche Messreihen in der InfluxDB liegen. Für die Steckdosen nicht nötig.</p><button class="btn g" id="chk">Prüfen</button><pre id="sch" class="muted" style="white-space:pre-wrap"></pre></div>`;
  updateCard(g);
  const pr = (p = {}) => `<tr><td><input type="date" value="${esc(p.valid_from || '')}"></td><td><input inputmode="decimal" value="${p.buy_ct ?? ''}"></td><td><input inputmode="decimal" value="${p.base_eur_month ?? ''}"></td><td><button class="btn g">✕</button></td></tr>`;
  const cr = (c = {}) => `<tr data-id="${c.id || ''}"><td><input value="${esc(c.name || '')}"></td><td><input value="${esc(c.measurement || '')}"></td><td><input value="${esc(c.field || '')}"></td><td><input type="color" value="${esc(c.color || '#f59e0b')}"></td><td><button class="btn g">✕</button></td></tr>`;
  $('#pt').insertAdjacentHTML('beforeend', prices.map(pr).join('')); $('#ct').insertAdjacentHTML('beforeend', cons.map(cr).join(''));
  const dec = s => Number(String(s).replace(',', '.')), r4 = v => Math.round(v * 1e4) / 1e4;
  // Preis-Zeilen nach Datum sortieren (Zeilen ohne Datum ans Ende).
  const sortPrices = () => {
    const t = $('#pt'), rows = [...t.querySelectorAll('tr')].slice(1);
    rows.sort((a, b) => (a.querySelector('input').value || '9999').localeCompare(b.querySelector('input').value || '9999')).forEach(r => t.appendChild(r));
  };
  main.onchange = async e => {
    if (e.target.type === 'date' && e.target.closest('#pt')) sortPrices();
    if (e.target.id === 'updAuto') try { renderUpdate(await api('/update', { method: 'POST', body: { action: 'auto', auto: e.target.checked } })); flash($('#mU'), 'Gespeichert'); } catch (x) { flash($('#mU'), x.message); }
  };
  main.onclick = async e => {
    const id = e.target.id, b = e.target.closest('button'); if (!b) return;
    if (b.textContent === '✕') return b.closest('tr').remove();
    if (id === 'addP') $('#pt').insertAdjacentHTML('beforeend', pr({ valid_from: new Date().toLocaleDateString('sv-SE') }));
    if (id === 'addC') $('#ct').insertAdjacentHTML('beforeend', cr({ measurement: '' }));
    if (id === 'saveP') try {
      const f = $('#net').checked ? 1.19 : 1;
      sortPrices();
      const list = [...$('#pt').querySelectorAll('tr')].slice(1).map(r => [...r.querySelectorAll('input')].map(i => i.value)).map(([a, bu, ba]) => ({ valid_from: a, buy_ct: r4(dec(bu) * f), base_eur_month: r4(dec(ba) * f) }));
      if (list.some(p => !isFinite(p.buy_ct) || !isFinite(p.base_eur_month))) throw new Error('Bitte alle Zahlen ausfüllen');
      const saved = await api('/prices', { method: 'PUT', body: list });
      $('#pt').innerHTML = '<tr><th>Gültig ab</th><th>Bezug ct/kWh</th><th>Grundpreis €/Monat</th><th></th></tr>' + saved.map(pr).join(''); $('#net').checked = false; flash($('#mP'), 'Gespeichert');
    } catch (x) { flash($('#mP'), x.message); }
    if (id === 'saveS') try { const iv = $('#inv').value.trim(); await api('/settings', { method: 'PUT', body: { feed_ct: dec($('#feed').value), invest_eur: iv === '' ? null : dec(iv) } }); flash($('#mS'), 'Gespeichert'); } catch (x) { flash($('#mS'), x.message); }
    if (id === 'disc') try {
      const found = await api('/discover'), have = new Set([...$('#ct').querySelectorAll('tr')].slice(1).map(tr => tr.querySelectorAll('input')[1].value));
      const fresh = found.filter(f => !have.has(f.measurement));
      fresh.forEach((f, i) => $('#ct').insertAdjacentHTML('beforeend', cr({ name: f.name, measurement: f.measurement, field: 'power', color: CCOL[(have.size + i) % CCOL.length] })));
      flash($('#mC'), fresh.length ? `${fresh.length} neue Steckdose(n) hinzugefügt, bitte prüfen und speichern` : `Nichts Neues gefunden (${found.length} Steckdosen in der Datenquelle, alle schon angelegt)`);
    } catch (x) { flash($('#mC'), x.message); }
    if (id === 'saveC') try { const trs = [...$('#ct').querySelectorAll('tr')].slice(1); await api('/consumers', { method: 'PUT', body: trs.map(tr => { const [n, m, f, c] = [...tr.querySelectorAll('input')].map(i => i.value); return { id: tr.dataset.id ? +tr.dataset.id : undefined, name: n, measurement: m, field: f, color: c }; }) }); flash($('#mC'), 'Gespeichert'); } catch (x) { flash($('#mC'), x.message); }
    if (id === 'saveN') try {
      const c = await api('/connection', { method: 'PUT', body: { url: $('#cUrl').value, org: $('#cOrg').value, bucket: $('#cBkt').value, token: $('#cTok').value } });
      $('#cTok').value = ''; $('#cTok').placeholder = c.tokenSet ? 'gespeichert, leer lassen zum Behalten' : 'noch kein Token';
      $('#mN').textContent = 'Gespeichert, teste Verbindung …';
      try { const sc = await api('/schema'), n = Object.values(sc.found).reduce((a, f) => a + f.length, 0); flash($('#mN'), `Gespeichert. Verbindung klappt (${n} Messreihen gefunden).`, 10000); } catch (x) { flash($('#mN'), 'Gespeichert, aber die Verbindung klappt nicht: ' + x.message, 10000); }
    } catch (x) { flash($('#mN'), x.message); }
    if (id === 'savePw') try { await api('/password', { method: 'PUT', body: { current: $('#pOld').value, password: $('#pNew').value } }); $('#pOld').value = $('#pNew').value = ''; flash($('#mW'), 'Passwort geändert'); } catch (x) { flash($('#mW'), x.message); }
    if (id === 'updNow') return updateNow(g);
    if (id === 'chk') { $('#sch').textContent = 'Prüfe …'; try { const s = await api('/schema'); $('#sch').textContent = 'Erwartet: ' + s.expected.join(', ') + '\n\nGefunden:\n' + Object.entries(s.found).map(([m, f]) => m + ': ' + f.join(', ')).join('\n'); } catch (x) { $('#sch').textContent = x.message; } }
  };
}
// ---------- Update (Einstellungen) ----------
const dt = s => s ? new Date(s).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'noch nie';
async function updateCard(g) {
  try { const u = await api('/update'); if (g === gen) renderUpdate(u); }
  catch (x) { if (g === gen && $('#upd')) $('#upd').innerHTML = `<div class="k">Update</div><div class="err">${esc(x.message)}</div>`; }
}
function renderUpdate(u) {
  const el = $('#upd'); if (!el) return;
  if (!u.enabled) { el.innerHTML = `<div class="k">Update</div><p>Installiert: <b>Version ${esc(u.running)}</b></p><p class="muted">Selbst-Update gibt es nur im Container auf der NAS.</p>`; return; }
  const l = u.latest;
  el.innerHTML = `<div class="k">Update</div>
    <p>Installiert: <b>Version ${esc(u.running)}</b>${l ? ` · Neueste freigegebene Version: <b>${esc(l.version)}</b>${l.date ? ` vom ${new Date(l.date).toLocaleDateString('de-DE')}` : ''}` : ''}</p>
    ${u.updateAvailable ? `<div class="warn">Version ${esc(l.version)} ist verfügbar.${l.notes ? `<div style="white-space:pre-wrap;margin-top:6px">${esc(l.notes)}</div>` : ''}</div>` : ''}
    ${u.lastError ? `<div class="err">${esc(u.lastError)}</div>` : ''}
    <p><label><input type="checkbox" id="updAuto" style="width:auto;min-width:0" ${u.auto ? 'checked' : ''}> Automatisch aktualisieren (sucht alle 6 Stunden nach einer neuen Version)</label></p>
    <p class="row"><button class="btn" id="updNow">Jetzt aktualisieren</button><span id="mU" class="muted"></span></p>
    <p class="muted">Zuletzt gesucht: ${dt(u.lastCheck)}${u.lastUpdate ? ` · Letztes Update: ${esc(u.lastUpdate.from)} → ${esc(u.lastUpdate.to)} am ${dt(u.lastUpdate.at)}` : ''}. Beim Update ist SolarPilot ein paar Sekunden nicht erreichbar. Startet eine neue Version nicht, geht SolarPilot von selbst auf die vorige zurück.</p>`;
}
async function updateNow(g) {
  const m = $('#mU'), b = $('#updNow'); b.disabled = true; m.textContent = 'Suche nach Updates …';
  try {
    const r = await api('/update', { method: 'POST', body: { action: 'install' } });
    if (!r.installed) { renderUpdate(r); flash($('#mU'), r.message); return; }
    m.textContent = r.message + ' Die Seite lädt gleich neu …';
    const from = me.version, until = Date.now() + 180e3;
    while (Date.now() < until && g === gen) {
      await new Promise(ok => setTimeout(ok, 3000));
      const x = await fetch('/api/me').then(r => r.json()).catch(() => null);
      if (x && x.version !== from) return location.reload();
    }
    if (g === gen) updateCard(g);
  } catch (x) { if ($('#mU')) { flash($('#mU'), x.message); $('#updNow').disabled = false; } }
}

function viewSetup() {
  main.innerHTML = `<form class="login card"><div class="k">Ersteinrichtung</div><p class="muted">Willkommen bei SolarPilot. Bitte einmalig ein Passwort für den Einstellungsbereich wählen und die Zugangsdaten der InfluxDB eintragen. Beides wird in SolarPilot gespeichert und später in den Einstellungen änderbar.</p>
    <label class="muted">Passwort (mind. 6 Zeichen)</label><input type="password" name="password" autocomplete="new-password">
    <label class="muted">InfluxDB-Adresse</label><input name="url" value="http://192.168.178.27:8086" autocapitalize="off">
    <label class="muted">Organisation</label><input name="org" value="solectrus" autocapitalize="off">
    <label class="muted">Bucket</label><input name="bucket" value="solectrus" autocapitalize="off">
    <label class="muted">Token</label><input type="password" name="token" autocomplete="off">
    <button class="btn">Einrichten</button><div id="e" class="err" style="display:none"></div></form>`;
  main.querySelector('form').onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    try { await api('/setup', { method: 'POST', body: { password: f.password.value, url: f.url.value, org: f.org.value, bucket: f.bucket.value, token: f.token.value } }); me = await api('/me'); location.hash = 'preise'; route(); } catch (x) { const el = $('#e'); el.style.display = 'block'; el.textContent = x.message; }
  };
}
function viewLogin() {
  if (me.setupNeeded) return viewSetup();
  main.innerHTML = `<form class="login card"><div class="k">Anmelden</div><input type="password" name="password" placeholder="Passwort" autocomplete="current-password" autofocus><button class="btn">Anmelden</button><div id="e" class="err" style="display:none"></div></form>`;
  main.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    try { await api('/login', { method: 'POST', body: { password: e.target.password.value } }); me = await api('/me'); route(); } catch (x) { const el = $('#e'); el.style.display = 'block'; el.textContent = x.message; }
  };
}

// ---------- Routing ----------
const views = { '': viewHome, verbraucher: viewConsumers, finanzen: viewFinance, vergleich: viewCompare, preise: viewAdmin };
async function route() {
  clearTimers(); charts = []; gen++; main.onclick = null; main.onchange = null; tip.style.display = 'none';
  const h = location.hash.slice(1);
  $('#nav').innerHTML = [['', 'Übersicht'], ['verbraucher', 'Verbraucher'], ['finanzen', 'Finanzen'], ['vergleich', 'Vergleich'], ['preise', 'Einstellungen']].map(([k, v]) => `<a href="#${k}" class="${h === k ? 'on' : ''}">${v}</a>`).join('') + (me.admin ? '<a href="#" id="lo">Abmelden</a>' : '');
  if (me.setupNeeded) return viewSetup();
  if (!me.admin && me.loginRequired && h !== 'preise') return viewLogin();
  (views[h] || viewHome)();
}
$('#nav').addEventListener('click', async e => { if (e.target.id === 'lo') { e.preventDefault(); await api('/logout', { method: 'POST' }); me.admin = false; location.hash = ''; route(); } });
addEventListener('hashchange', route);
me = await fetch('/api/me').then(r => r.json()).catch(() => ({ admin: false, loginRequired: true }));
route();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');

// Vollbild-Knopf: nur wo der Browser es erlaubt (iPhone-Safari nicht).
if (document.documentElement.requestFullscreen) {
  const fs = document.createElement('button'); fs.id = 'fs'; fs.title = 'Vollbild an/aus'; fs.textContent = '⛶';
  fs.onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});
  document.querySelector('header').appendChild(fs);
}
