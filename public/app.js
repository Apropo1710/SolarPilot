const $ = s => document.querySelector(s), main = $('#main');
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
  if (!el._o || el._o.labels.length !== o.labels.length || el._o.labels[0] !== o.labels[0] || el._o.labels.at(-1) !== o.labels.at(-1)) el._win = el._sel = null;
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
      g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linejoin="round"${s.dash ? ' stroke-dasharray="6 5"' : ''}/>`;
      if (n === 1) s.values.forEach((v, i) => { if (v != null) g += `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${s.color}"/>`; });
    }
    const tools = N > minWin ? `<div class="zt"><button data-z="in" title="Vergrößern">＋</button><button data-z="out" title="Verkleinern"${zoomed ? '' : ' disabled'}>−</button><button data-z="all" title="Alles zeigen"${zoomed ? '' : ' disabled'}>Alles</button></div>` : '';
    const bar = zoomed ? `<div class="zb"><div class="zth" style="left:${a / N * 100}%;width:${n / N * 100}%"></div></div>` : '';
    el.innerHTML = `${tools}<svg viewBox="0 0 ${W} ${h}" width="${W}" height="${h}"${zoomed ? ' class="pan"' : ''}>${g}<g class="mk"></g></svg><div class="ci" hidden></div>${bar}`;
    const svg = el.querySelector('svg'), pw = W - L - R;
    const zoom = f => { const c = (a + b) / 2, half = Math.max(minWin, (b - a + 1) * f) / 2; el._win = f === 0 ? null : { a: c - half + 0.5, b: c + half - 0.5 }; draw(); };
    el.querySelectorAll('[data-z]').forEach(btn => btn.onclick = () => zoom({ in: 0.5, out: 2, all: 0 }[btn.dataset.z]));
    // Infofenster: bleibt stehen, bis woanders getippt wird. Zeigt nur Reihen mit Wert ungleich 0, liegt oben auf der Seite
    // gegenüber der Stelle, die angetippt wurde (so verdeckt der Finger es nicht).
    const info = el.querySelector('.ci'), mk = svg.querySelector('.mk'), tr = el.querySelector('.zt');
    const paint = () => {
      const k = el._sel == null ? -1 : el._sel - a;
      if (k < 0 || k >= n) { info.hidden = true; mk.innerHTML = ''; return; }
      const rows = series.map(s => ({ s, v: s.values[k] })).filter(r => r.v != null && num(r.v, 2) !== num(0, 2) && num(r.v, 2) !== '-' + num(0, 2)).sort((p, q) => q.v - p.v);
      info.innerHTML = `<b>${esc(labels[k])}</b>` + (rows.length ? rows.map(r => `<div><span class="dot" style="background:${r.s.color}"></span>${esc(r.s.name)}: <b>${num(r.v, 2)}</b> ${esc(unit)}</div>`).join('') : '<div class="muted">Keine Werte (alles 0)</div>');
      info.hidden = false; const right = x(k) < W / 2;
      info.style.left = right ? 'auto' : (L + 6) + 'px'; info.style.right = right ? R + 'px' : 'auto'; info.style.top = (tr ? 36 : 6) + 'px';
      mk.innerHTML = `<line x1="${x(k)}" x2="${x(k)}" y1="${T}" y2="${h - B}" stroke="#8b95b3" stroke-dasharray="3 3"/>` + rows.map(r => `<circle cx="${x(k)}" cy="${y(r.v)}" r="4" fill="${r.s.color}" stroke="#0b1020"/>`).join('');
    };
    const show = e => {
      const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width;
      el._sel = a + Math.max(0, Math.min(n - 1, Math.round((px - L) / pw * (n - 1)))); paint();
    };
    paint();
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
    svg.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { el._sel = null; paint(); } });
    if (zoomed) {
      dragger(svg, () => -(n - 1) / (svg.getBoundingClientRect().width * pw / W));
      const th = el.querySelector('.zth'); dragger(th, () => N / el.querySelector('.zb').getBoundingClientRect().width);
      el.querySelector('.zb').addEventListener('pointerdown', e => { if (e.target !== e.currentTarget) return; const r = e.currentTarget.getBoundingClientRect(), c = (e.clientX - r.left) / r.width * N, half = n / 2; el._win = { a: c - half, b: c + half - 1 }; draw(); });
    }
  };
  el._draw = draw; if (!charts.includes(el)) charts.push(el); draw();
}
// Tippen außerhalb des Diagramms schließt dessen Infofenster.
document.addEventListener('pointerdown', e => charts.forEach(el => { if (el.isConnected && el._sel != null && !el.contains(e.target)) { el._sel = null; el._draw(); } }));
let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => charts.forEach(el => el.isConnected && el._draw()), 150); });
// Legende zum Antippen: Linie aus- und einblenden. Gilt für alle Diagramme und bleibt im Browser gespeichert.
const hidden = new Set((() => { try { return JSON.parse(localStorage.getItem('spHidden')) || []; } catch { return []; } })());
const legend = s => `<div class="muted lg">${s.map(x => `<button class="lgb${hidden.has(x.name) ? ' off' : ''}" data-n="${esc(x.name)}" title="Antippen zum Aus- oder Einblenden"><span class="dot${x.dash ? ' dash' : ''}" style="background:${x.color}"></span>${esc(x.name)}</button>`).join('')}<span class="hint">Antippen blendet aus</span></div>`;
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
  main.innerHTML = `<div class="grid" id="tiles"></div><div class="card"><div class="k">Energiefluss</div><div id="flow"></div></div><div class="card" id="fc"></div><div class="card"><div id="pk"></div><div id="mb"></div><div id="ttl" class="k" style="margin:4px 0"></div><div class="k" id="ct" style="margin:2px 0 6px"></div><div id="ch"></div><div id="lg"></div><div id="msg"></div></div><div class="grid" id="sums"></div>`;
  const liveTick = async () => {
    try {
      const { values: v, ageSec } = await api('/live'); if (g !== gen) return; const kw = k => v[k] == null ? null : v[k] / 1000;
      const pv = kw('pv'), house = kw('house'), imp = kw('import'), exp = kw('export'), ch = kw('charge'), dis = kw('discharge');
      const bat = ch != null || dis != null ? (ch || 0) - (dis || 0) : null, net = imp != null || exp != null ? (imp || 0) - (exp || 0) : null;
      $('#tiles').innerHTML = tile('Erzeugung', num(pv, 2), 'kW', 'var(--pv)') + tile('Hausverbrauch', num(house, 2), 'kW', 'var(--house)')
        + tile('Akku', v.soc == null ? '–' : num(v.soc, 0), `% ${bat == null ? '' : bat > 0.02 ? '· lädt ' + num(bat, 2) + ' kW' : bat < -0.02 ? '· entlädt ' + num(-bat, 2) + ' kW' : ''}`, 'var(--bat)')
        + tile('Netz', num(net == null ? null : Math.abs(net), 2), `kW ${net == null ? '' : net > 0.02 ? 'Bezug' : net < -0.02 ? 'Einspeisung' : ''}`, net > 0 ? 'var(--grid)' : 'var(--feed)');
      flowUpdate($('#flow'), flow({ pv, house, bat, net, soc: v.soc }), (ageSec == null ? '<div class="warn">Keine Live-Werte der letzten 30 Minuten.</div>' : `<div class="muted">Stand vor ${ageSec} s. Aufteilung: Erzeugung zuerst ins Haus, dann in den Akku, der Rest ins Netz.</div>`));
    } catch (e) { $('#tiles').innerHTML = `<div class="err">Live-Werte: ${esc(e.message)}</div>`; }
  };
  liveTick(); timers.push(setInterval(liveTick, 10000));
  const fcTick = () => show(['/forecast'], i => { if (g === gen && $('#fc')) $('#fc').innerHTML = fcCard(i); }, e => { if ($('#fc')) $('#fc').innerHTML = `<div class="k">Prognose</div><div class="err">${esc(e.message)}</div>`; });
  fcTick(); timers.push(setInterval(fcTick, 5 * 60e3));
  rangeView(r => {
    $('#ttl').textContent = title(r);
    const isH = r.gran === 'hour', cost = state.mode === 'cost';
    // Prognose: im Tagesdiagramm auch die kommenden Stunden zeigen (dort gibt es noch keine Messwerte).
    const fcs = !cost && r.forecast && (isH || r.gran === 'day') ? r.forecast : null;
    let bs = r.buckets;
    if (fcs) { const have = new Set(bs.map(b => b.key)), extra = Object.keys(fcs).filter(k => !have.has(k)).map(k => ({ key: k })); if (extra.length) bs = [...bs, ...extra].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0); }
    const labels = bs.map(b => label(b, r.gran, r.range === 'custom'));
    $('#ct').textContent = chartTitle(isH, cost);
    const S = cost
      ? [{ name: 'Netzkosten', color: '#f87171', values: bs.map(b => b.cost?.gridCost ?? null) }, { name: 'Einspeisevergütung', color: '#a78bfa', values: bs.map(b => b.cost?.feedRevenue ?? null) }, { name: 'Ersparnis', color: '#34d399', values: bs.map(b => b.cost?.saving ?? null), area: true }]
      : [{ name: 'Erzeugung', color: '#fbbf24', values: bs.map(b => b.pv), area: true }, { name: 'Verbrauch', color: '#60a5fa', values: bs.map(b => b.house) }, { name: 'Netzbezug', color: '#f87171', values: bs.map(b => b.import) }, { name: 'Einspeisung', color: '#a78bfa', values: bs.map(b => b.export) }];
    if (fcs) { const ks = Object.keys(fcs).sort(), lo = ks[0], hi = ks.at(-1); S.push({ name: 'Prognose', color: '#fde68a', dash: true, values: bs.map(b => fcs[b.key] ?? (isH && b.key >= lo && b.key <= hi ? 0 : null)) }); }
    if (!bs.length) $('#ch').innerHTML = noData; else lineChart($('#ch'), { labels, series: S, unit: cost ? '€' : isH ? 'kW' : 'kWh' });
    $('#lg').innerHTML = legend(S);
    const t = r.totals, c = t.cost;
    const fcSum = fcs ? Object.values(fcs).reduce((a, v) => a + v, 0) : null;
    $('#sums').innerHTML = tile('Erzeugung', num(t.pv), 'kWh') + (r.expectedToday != null && !cost ? tile('Heute erwartet', num(r.expectedToday), 'kWh', '#fde68a') : fcs ? tile('Vorhergesagt', num(fcSum), 'kWh', '#fde68a') : '') + tile('Verbrauch', num(t.house), 'kWh') + tile('Netzbezug', num(t.import), 'kWh') + tile('Einspeisung', num(t.export), 'kWh')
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
// Gleiche Struktur wie vorher: nur Attribute und Texte übernehmen, Elemente bleiben stehen (Animation läuft flüssig weiter). Sonst komplett neu setzen.
function flowUpdate(box, svg, note) {
  const cur = box.querySelector('svg'), t = document.createElement('template'); t.innerHTML = svg;
  const nw = t.content.firstElementChild, a = cur ? [...cur.querySelectorAll('*')] : [], b = [...nw.querySelectorAll('*')];
  if (!cur || a.length !== b.length || cur.getAttribute('viewBox') !== nw.getAttribute('viewBox')) box.innerHTML = '<div class="fsvg"></div><div class="fnote"></div>', box.firstChild.appendChild(nw);
  else b.forEach((e, i) => {
    for (const n of e.getAttributeNames()) if (a[i].getAttribute(n) !== e.getAttribute(n)) a[i].setAttribute(n, e.getAttribute(n));
    if (e.localName === 'text' && a[i].textContent !== e.textContent) a[i].textContent = e.textContent;
  });
  box.querySelector('.fnote').innerHTML = note;
}
function flow({ pv, house, bat, net, soc }) {
  const f = flows({ pv, house, bat, net }), on = v => v > 0.02;
  // Handy: größere Kreise und Schrift, Bild enger beschnitten (Knoten liegen zwischen x 42 und 438). PC bleibt wie bisher.
  const big = matchMedia('(max-width:600px)').matches, R = big ? 44 : 38, F = big ? [16, 16, 15] : [15, 14, 11];
  const C = { pv: '#fbbf24', grid: '#f87171', bat: '#34d399' };
  // Feste Struktur (Linie + Beschriftung immer vorhanden), damit flowUpdate nur Attribute ändert und die CSS-Animation ungestört weiterläuft.
  const line = (d, c, v, dur, lx, ly) => `<path d="${d}" stroke="${c}" class="fl${on(v) ? ' on' : ''}" style="--d:${dur}s"/><text x="${lx}" y="${ly}" fill="${c}" font-size="${F[2]}" text-anchor="middle" stroke="none">${on(v) ? num(v, 2) : ''}</text>`;
  const node = (cx, cy, c, name, val) => `<circle cx="${cx}" cy="${cy}" r="${R}" fill="#10172b" stroke="${c}" stroke-width="2"/><text x="${cx}" y="${cy - (big ? 3 : 2)}" fill="#e8ecf8" font-size="${F[0]}" text-anchor="middle">${name}</text><text x="${cx}" y="${cy + (big ? 15 : 14)}" fill="${c}" font-size="${F[1]}" text-anchor="middle">${val}</text>`;
  const k = v => v == null ? '–' : num(Math.abs(v), 2) + ' kW';
  return `<svg viewBox="${big ? '32 0 416 298' : '0 0 480 300'}"><g fill="none" stroke-width="3" stroke-linecap="round">
    ${line('M222 78L98 172', C.pv, f.pvHouse, 2.2, 148, 118)}${line('M240 85V165', C.pv, f.pvBat, 2.2, 258, 128)}${line('M258 78L382 172', C.pv, f.pvGrid, 2.2, 332, 118)}
    ${line('M200 205H122', C.bat, f.batHouse, 2.6, 160, 197)}${line('M360 205H280', C.grid, f.gridBat, 2.6, 320, 197)}${line('M280 205H360', C.bat, f.batGrid, 2.6, 320, 197)}
    ${line('M384 238Q240 300 96 238', C.grid, f.gridHouse, 3, 240, 282)}</g>
    ${node(240, 45, C.pv, 'PV', k(pv))}${node(80, 205, '#60a5fa', 'Haus', k(house))}${node(240, 205, C.bat, soc == null ? 'Akku' : 'Akku ' + num(soc, 0) + ' %', k(bat))}${node(400, 205, net > 0 ? C.grid : '#a78bfa', 'Netz', k(net))}</svg>`;
}

// Prognose-Karte der Übersicht: heute / morgen erwartete Erzeugung.
function fcCard(i) {
  const link = `<a href="#preise" data-tab="anlage" class="fcl">Mehr → Einstellungen → Anlage</a>`;
  if (!i.configured) return `<div class="k">Prognose</div><div class="muted">Noch nicht eingerichtet. Unter ${link} Standort und Dachflächen eintragen, dann steht hier, wie viel Sonnenstrom heute und morgen zu erwarten ist.</div>`;
  const name = d => d === i.today ? 'Heute' : d === addDay(i.today, 1) ? 'Morgen' : new Date(d + 'T12:00').toLocaleDateString('de-DE', { weekday: 'long' });
  const days = i.days.map(d => `<div class="fd"><div class="k">${name(d.date)} erwartet</div><div class="v" style="color:#fde68a">${num(d.kwh)} <small>kWh</small></div>${d.date === i.today && i.actualToday != null ? `<div class="muted">${i.source === 'own' ? 'davon schon erzeugt' : 'bisher erzeugt'} ${num(i.actualToday)} kWh</div>` : ''}${d.live != null && Math.abs(d.live - d.kwh) >= 0.05 ? `<div class="muted">Hochrechnung jetzt: ${num(d.live)} kWh</div>` : ''}</div>`).join('');
  const own = i.source === 'own', o = i.own || {}, last = own ? o.lastOk : i.lastOk;
  const stand = last ? `Stand ${new Date(last).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : 'noch kein Abruf';
  const fsT = (i.fsDays || []).filter(d => d.date === i.today || d.date === addDay(i.today, 1)).map(d => `${d.date === i.today ? 'heute' : 'morgen'} ${num(d.kwh)} kWh`).join(', ');
  const corr = own && o.corr && Math.abs(o.corr - 1) >= 0.05 ? `<div class="muted">Heute bisher ${o.corr < 1 ? 'weniger' : 'mehr'} Sonne als vorhergesagt, der Rest des Tages ist entsprechend ${o.corr < 1 ? 'gesenkt' : 'angehoben'}.</div>` : '';
  const a = i.acc || {}, accT = a.own || a.fs ? `Treffsicherheit (Abweichung der Morgen-Prognose vom echten Ergebnis, letzte 30 Tage): ${[a.own && `eigene ${num(a.own.pct, 0)} % (${a.own.days} Tage)`, a.fs && `Forecast.Solar ${num(a.fs.pct, 0)} % (${a.fs.days} Tage)`].filter(Boolean).join(', ')}. Kleiner ist besser.` : 'Treffsicherheit: wird ab morgen täglich gesammelt.';
  return `<div class="k">Prognose</div>${days ? `<div class="fds">${days}</div>` : '<div class="muted" style="margin:6px 0">Noch keine Werte. Die erste Prognose wird gerade abgerufen.</div>'}${corr}`
    + (!own && o.error && !o.learning ? `<div class="warn">Eigene Prognose: ${esc(o.error)}</div>` : '')
    + (i.error && (!i.lastOk || Date.now() - i.lastOk > 6 * 36e5) && !own ? `<div class="warn">${esc(i.error)}</div>` : '')
    + `<div class="muted" style="margin-top:6px">${own ? `Eigene Prognose aus Wetterdaten (Open-Meteo, Deutscher Wetterdienst), gelernt aus ${o.model?.days ?? 0} Tagen deiner Anlage, ${stand}.${fsT ? ' Zum Vergleich Forecast.Solar: ' + fsT + '.' : ''}` : `Wetterbasierte Schätzung von Forecast.Solar, ${stand}.${o.learning ? ' Die eigene Prognose lernt gerade aus deinen Messwerten und übernimmt danach.' : ''}`} Im Tagesdiagramm als gestrichelte Linie.</div>`
    + `<div class="muted" style="margin-top:4px">${accT}</div>`;
}
document.addEventListener('click', e => { const a = e.target.closest('a[data-tab]'); if (a) try { localStorage.setItem('spTab', a.dataset.tab); } catch { /* egal */ } });

function viewConsumers() {
  main.innerHTML = `<div class="card"><div id="pk"></div><div id="mb"></div><div id="ttl" class="k" style="margin:4px 0"></div><div class="k" id="ct" style="margin:2px 0 6px"></div><div id="ch"></div><div id="lg"></div></div><div class="card tbl"><label class="srt muted">Sortieren nach <select id="srt"></select></label><div id="tb"></div></div><div id="msg"></div>`;
  const SORTS = [['kwh', 'Verbrauch (höchster zuerst)'], ['name', 'Name (A–Z)'], ['share', 'Anteil (höchster zuerst)'], ['cost', 'Netzkosten (höchste zuerst)']];
  let sort = 'kwh'; try { const x = localStorage.getItem('spSort'); if (SORTS.some(o => o[0] === x)) sort = x; } catch { /* egal */ }
  $('#srt').innerHTML = SORTS.map(o => `<option value="${o[0]}"${o[0] === sort ? ' selected' : ''}>${o[1]}</option>`).join('');
  let last = null;
  const table = r => {
    const t = r.totals, tc = t.cost?.cons || {};
    const rows = r.consumers.map(c => ({ c, k: t.cons[c.id], cost: tc[c.id] }));
    const key = { kwh: x => x.k, share: x => x.k, cost: x => x.cost };
    rows.sort((a, b) => sort === 'name' ? a.c.name.localeCompare(b.c.name, 'de') : (key[sort](b) ?? -Infinity) - (key[sort](a) ?? -Infinity) || a.c.name.localeCompare(b.c.name, 'de'));
    const tr = (c, k, cost) => `<tr><td><span class="dot" style="background:${c.color}"></span>${esc(c.name)}</td><td class="n">${num(k)}</td><td class="n">${t.house ? num((k ?? 0) / t.house * 100, 0) + ' %' : '–'}</td><td class="n">${eur(cost)}</td></tr>`;
    $('#tb').innerHTML = `<table><tr><th>Verbraucher</th><th class="n">kWh</th><th class="n">Anteil</th><th class="n">Netzkosten</th></tr>${rows.map(x => tr(x.c, x.k, x.cost)).join('')}${tr({ name: 'Rest vom Haus', color: '#8b95b3' }, t.rest, tc.rest)}
      <tr><td><b>Haus gesamt</b></td><td class="n"><b>${num(t.house)}</b></td><td></td><td class="n"><b>${eur(t.cost?.gridCost)}</b></td></tr></table>`;
  };
  $('#srt').onchange = e => { sort = e.target.value; try { localStorage.setItem('spSort', sort); } catch { /* egal */ } if (last) table(last); };
  rangeView(r => {
    last = r;
    $('#ttl').textContent = title(r);
    const cost = state.mode === 'cost', isH = r.gran === 'hour';
    $('#ct').textContent = cost ? 'Netzkosten je Verbraucher in €' : chartTitle(isH, false);
    const cs = [...r.consumers.map(c => ({ id: c.id, name: c.name, color: c.color })), { id: 'rest', name: 'Rest vom Haus', color: '#8b95b3' }];
    const val = (b, id) => cost ? (b.cost?.cons?.[id] ?? null) : id === 'rest' ? b.rest : b.cons[id];
    const S = cs.map(c => ({ name: c.name, color: c.color, values: r.buckets.map(b => val(b, c.id)) }));
    if (r.buckets.length) lineChart($('#ch'), { labels: r.buckets.map(b => label(b, r.gran, r.range === 'custom')), series: S, unit: cost ? '€' : isH ? 'kW' : 'kWh' }); else $('#ch').innerHTML = noData;
    $('#lg').innerHTML = legend(S);
    table(r); const t = r.totals;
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
  const hl = (k, dir, c, v, b) => early(k, dir, c, v) || (b != null && c.complete && v === b && !cols.some(x => early(k, dir, x, x.t[k])));
  const label = mode === 'same' ? `Jan bis ${MONTHS[done - 1]}` : 'ganze Jahre';
  el.innerHTML = `<div class="seg"><div class="k" style="margin-right:8px">Jahre im Vergleich</div><button data-y="full" class="${mode === 'full' ? 'on' : ''}">Ganze Jahre</button>${done > 0 ? `<button data-y="same" class="${mode === 'same' ? 'on' : ''}">Gleicher Zeitraum (Jan bis ${MONTHS[done - 1]})</button>` : ''}</div>
    <table class="pc"><tr><th></th>${cols.map(c => `<th class="n">${c.y}${c.note ? `<br><span class="muted">${c.note}</span>` : ''}</th>`).join('')}</tr>
    ${rows.map(([n, k, f, dir]) => { const b = best(k, dir); return `<tr><td>${n}</td>${cols.map(c => { const v = c.t[k]; return `<td class="n${hl(k, dir, c, v, b) ? ' best' : ''}">${v == null ? '–' : f(v)}</td>`; }).join('')}</tr>`; }).join('')}</table>
    <div class="mob">${rows.map(([n, k, f, dir]) => { const b = best(k, dir); return `<div class="mc"><div class="k">${n}</div>${cols.map(c => { const v = c.t[k]; return `<div class="ml${hl(k, dir, c, v, b) ? ' best' : ''}"><span>${c.y}${c.note ? ` <span class="muted">${c.note}</span>` : ''}</span><span class="n">${v == null ? '–' : f(v)}</span></div>`; }).join('')}</div>`; }).join('')}</div>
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
    $('#rec').innerHTML = `<div class="k" style="margin-bottom:6px">Rekorde</div><table class="rs">${row('Bester Erzeugungstag', rec.day.pv, d)}${row('Höchster Verbrauch an einem Tag', rec.day.house, d)}${row('Höchster Netzbezug an einem Tag', rec.day.import, d)}${row('Höchste Einspeisung an einem Tag', rec.day.export, d)}${row('Bester Erzeugungsmonat', rec.month.pv, mo)}${row('Höchster Verbrauch in einem Monat', rec.month.house, mo)}</table><div class="muted" style="margin-top:6px">Nur vollständige Tage und Monate.</div>${building(r)}`;
  }, e => { $('#ch').innerHTML = `<div class="err">${esc(e.message)}</div>`; });
}

async function viewAdmin() {
  const g = gen;
  if (!me.admin) return viewLogin();
  const [prices, cons, st, cn] = await Promise.all([api('/prices'), api('/consumers'), api('/settings'), api('/connection')]); if (g !== gen) return;
  const TABS = [['preise', 'Preise'], ['anlage', 'Anlage'], ['geraete', 'Verbraucher'], ['quelle', 'Datenquelle'], ['zugang', 'Zugang']];
  main.innerHTML = `<div class="seg" id="stabs">${TABS.map(([k, v]) => `<button data-t="${k}">${v}</button>`).join('')}</div><div class="sec" data-s="preise"><div class="card tbl"><div class="k">Preis-Zeiträume</div><p class="muted">Jede Stunde wird mit dem Preis gerechnet, der an diesem Tag gültig war. Ein Eintrag gilt, bis ein neuerer beginnt. Preise brutto eintragen (inklusive 19 % USt), so wie sie ein Privatkunde zahlt. Eventuelle Stromsteuer zum Arbeitspreis dazurechnen.</p>
    <table id="pt" class="rs"><tr><th>Gültig ab</th><th>Bezug ct/kWh</th><th>Grundpreis €/Monat</th><th></th></tr></table>
    <p><label class="muted"><input type="checkbox" id="net" style="width:auto;min-width:0"> Die eingegebenen Werte sind netto (19 % USt wird beim Speichern aufgeschlagen)</label></p>
    <p class="row"><button class="btn g" id="addP">+ Zeitraum</button><button class="btn" id="saveP">Speichern</button><span id="mP" class="muted"></span></p></div>
    <div class="card tbl"><div class="k">Allgemein</div><table class="rs"><tr><td>Einspeisevergütung ct/kWh</td><td><input id="feed" inputmode="decimal" value="${st.feed_ct}"></td></tr><tr><td>Anschaffungskosten der Anlage € (optional, für die Amortisation)</td><td><input id="inv" inputmode="decimal" value="${st.invest_eur ?? ''}"></td></tr></table>
    <p class="row"><button class="btn" id="saveS">Speichern</button><span id="mS" class="muted"></span></p></div>
    </div><div class="sec" data-s="anlage">${ANLAGE}</div><div class="sec" data-s="geraete"><div class="card tbl"><div class="k">Verbraucher</div><p class="muted">Steckdosen und andere messende Geräte aus ioBroker: <b>„Geräte suchen“</b> drücken und die gewünschten anhaken. Mit „Datenpunkt ändern“ wählst du im ioBroker-Objektbaum einen anderen Datenpunkt, der bisherige Verlauf bleibt erhalten. Danach immer <b>„Speichern“</b>, ohne Speichern wird nichts übernommen. „Rest vom Haus“ wird automatisch berechnet. Voraussetzung ist das SolarPilot-Skript in ioBroker (siehe ioBroker-Anbindung unten).</p>
    <table id="ct" class="rs"><tr><th>Name</th><th>ioBroker-Datenpunkt</th><th>Messreihe</th><th>Feld</th><th>Farbe</th><th></th></tr></table>
    <p class="row"><button class="btn g" id="disc">Geräte suchen …</button><button class="btn g" id="addC">+ Verbraucher von Hand</button><button class="btn" id="saveC">Speichern</button><span id="mC" class="muted"></span></p></div>
    </div><div class="sec" data-s="quelle"><div class="card" id="iob"><div class="k">ioBroker-Anbindung</div><div id="iobSt" class="muted">Lade …</div>
    <p class="muted">Das SolarPilot-Skript läuft in ioBroker (JavaScript-Adapter). Es meldet sich von selbst bei SolarPilot, schreibt die Werte der ausgewählten Geräte jede Minute in die InfluxDB und liefert die Geräteliste und den Objektbaum. Eine ioBroker-Adresse braucht SolarPilot deshalb nicht. Einrichten: Skript kopieren oder herunterladen, in ioBroker unter <b>Skripte</b> ein neues JavaScript anlegen, alles hineinkopieren, speichern und starten. Das alte Skript „Shelly-Steckdosen → SolarPilot“ danach stoppen.</p>
    <table class="rs"><tr><td>Adresse von SolarPilot, wie ioBroker sie erreicht</td><td><input id="iUrl" autocapitalize="off"></td></tr>
    </table>
    <p class="row"><button class="btn" id="iCopy">Skript kopieren</button><button class="btn g" id="iDl">Skript herunterladen</button><button class="btn g" id="iKey">Neuen Schlüssel erzeugen</button><span id="mI" class="muted"></span></p>
    <textarea id="iTxt" readonly style="display:none"></textarea></div>
    <div class="card tbl"><div class="k">Datenquelle (InfluxDB)</div><p class="muted">Hier stehen die Zugangsdaten zur InfluxDB. Sie werden in SolarPilot gespeichert. <b>Ein Token für alles:</b> SolarPilot liest damit die Messwerte, und das ioBroker-Skript schreibt damit die Geräte. Er braucht deshalb Lese- und Schreibrecht auf den Bucket (in InfluxDB: Load Data → API Tokens). Den Token zeigt SolarPilot nie an; Feld leer lassen = bisherigen behalten. Adresse nur ändern, wenn sich die InfluxDB selbst geändert hat.</p>
    <table class="rs"><tr><td>InfluxDB-Adresse</td><td><input id="cUrl" value="${esc(cn.url)}" autocapitalize="off"></td></tr><tr><td>Organisation</td><td><input id="cOrg" value="${esc(cn.org)}" autocapitalize="off"></td></tr><tr><td>Bucket</td><td><input id="cBkt" value="${esc(cn.bucket)}" autocapitalize="off"></td></tr><tr><td>Token</td><td><input id="cTok" type="password" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" placeholder="${cn.tokenSet ? 'gespeichert, leer lassen zum Behalten' : 'noch kein Token'}"></td></tr></table>
    <p class="row"><button class="btn" id="saveN">Speichern und testen</button><span id="mN" class="muted"></span></p>
    <details style="margin-top:10px"><summary class="muted">Erweitert: getrennter Schreib-Token</summary><p class="muted">Nur nötig, wenn der Token oben nur lesen darf. Dieser Token wird dann nur vom ioBroker-Skript zum Schreiben benutzt. Wer oben einen neuen Token speichert, ersetzt damit einen alten Schreib-Token automatisch.</p>
    <input id="iTok" type="password" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true"><div class="row" style="margin-top:6px"><button class="btn g sm" id="iTokS">Schreib-Token speichern</button><button class="btn g sm" id="iTokC">Entfernen</button></div></details></div>
    <div class="card"><div class="k">Datenquelle prüfen</div><p class="muted">Nur zur Fehlersuche: zeigt, welche Messreihen in der InfluxDB liegen. Für die Steckdosen nicht nötig.</p><button class="btn g" id="chk">Prüfen</button><pre id="sch" class="muted" style="white-space:pre-wrap"></pre></div></div>
    <div class="sec" data-s="zugang"><div class="card tbl"><form id="pwf" method="post" action="#"><div class="k">Passwort ändern</div>
    <input type="text" name="username" value="admin" autocomplete="username" class="vh" tabindex="-1" aria-hidden="true">
    <table class="rs"><tr><td>Aktuelles Passwort</td><td><input id="pOld" name="current-password" type="password" autocomplete="current-password"></td></tr><tr><td>Neues Passwort (mind. 6 Zeichen)</td><td><input id="pNew" name="new-password" type="password" autocomplete="new-password"></td></tr></table>
    <p class="row"><button class="btn" id="savePw" type="submit">Passwort ändern</button><span id="mW" class="muted"></span></p></form></div>
    <div class="card" id="upd"><div class="k">Update</div><p class="muted">Lade …</p></div></div>`;
  updateCard(g); iobCard(g); anlageCard(g); $('#iUrl').value = location.origin;
  const pr = (p = {}) => `<tr><td data-l="Gültig ab"><input type="date" value="${esc(p.valid_from || '')}"></td><td data-l="Bezug ct/kWh"><input inputmode="decimal" value="${p.buy_ct ?? ''}"></td><td data-l="Grundpreis €/Monat"><input inputmode="decimal" value="${p.base_eur_month ?? ''}"></td><td><button class="btn g">✕</button></td></tr>`;
  const cr = (c = {}) => `<tr data-id="${c.id || ''}" data-iob="${esc(c.iob_id || '')}"><td class="cn" data-l="Name"><span class="dot" style="background:${esc(c.color || '#f59e0b')}"></span><input value="${esc(c.name || '')}"><button type="button" class="btn g sm tg" title="Details">▾</button></td><td class="dp" data-l="ioBroker-Datenpunkt">${dpCell(c.iob_id)}</td><td data-l="Messreihe"><input value="${esc(c.measurement || '')}"></td><td data-l="Feld"><input value="${esc(c.field || '')}" style="min-width:60px"></td><td data-l="Farbe"><input type="color" value="${esc(c.color || '#f59e0b')}"></td><td><button class="btn g">✕</button></td></tr>`;
  $('#pt').insertAdjacentHTML('beforeend', prices.map(pr).join('')); $('#ct').insertAdjacentHTML('beforeend', cons.map(cr).join(''));
  const dec = s => Number(String(s).replace(',', '.')), r4 = v => Math.round(v * 1e4) / 1e4;
  // Preis-Zeilen nach Datum sortieren (Zeilen ohne Datum ans Ende).
  const sortPrices = () => {
    const t = $('#pt'), rows = [...t.querySelectorAll('tr')].slice(1);
    rows.sort((a, b) => (a.querySelector('input').value || '9999').localeCompare(b.querySelector('input').value || '9999')).forEach(r => t.appendChild(r));
  };
  $('#pwf').onsubmit = e => e.preventDefault();
  const tab = k => { try { localStorage.setItem('spTab', k); } catch { /* egal */ } main.querySelectorAll('.sec').forEach(x => x.hidden = x.dataset.s !== k); main.querySelectorAll('#stabs button').forEach(x => x.classList.toggle('on', x.dataset.t === k)); };
  tab(TABS.some(([k]) => k === localStorage.getItem('spTab')) ? localStorage.getItem('spTab') : 'preise');
  main.onchange = async e => {
    if (e.target.type === 'date' && e.target.closest('#pt')) sortPrices();
    if (e.target.type === 'color' && e.target.closest('#ct')) e.target.closest('tr').querySelector('.dot').style.background = e.target.value;
    if (e.target.id === 'updAuto') try { renderUpdate(await api('/update', { method: 'POST', body: { action: 'auto', auto: e.target.checked } })); flash($('#mU'), 'Gespeichert'); } catch (x) { flash($('#mU'), x.message); }
  };
  main.onclick = async e => {
    const id = e.target.id, b = e.target.closest('button'); if (!b) return;
    if (b.dataset.t) return tab(b.dataset.t);
    if (b.closest('[data-s="anlage"]')) return anlageClick(b);
    if (b.classList.contains('tg')) return b.closest('tr').classList.toggle('open');
    if (b.textContent === '✕') return b.closest('tr').remove();
    if (id === 'addP') $('#pt').insertAdjacentHTML('beforeend', pr({ valid_from: new Date().toLocaleDateString('sv-SE') }));
    if (id === 'addC') { $('#ct').insertAdjacentHTML('beforeend', cr({ measurement: '', field: 'power', color: CCOL[($('#ct').rows.length - 1) % CCOL.length] })); $('#ct').rows[$('#ct').rows.length - 1].classList.add('open'); }
    if (b.dataset.pick != null) return pickDatapoint(b.closest('tr'), cr);
    if (id === 'saveP') try {
      const f = $('#net').checked ? 1.19 : 1;
      sortPrices();
      const list = [...$('#pt').querySelectorAll('tr')].slice(1).map(r => [...r.querySelectorAll('input')].map(i => i.value)).map(([a, bu, ba]) => ({ valid_from: a, buy_ct: r4(dec(bu) * f), base_eur_month: r4(dec(ba) * f) }));
      if (list.some(p => !isFinite(p.buy_ct) || !isFinite(p.base_eur_month))) throw new Error('Bitte alle Zahlen ausfüllen');
      const saved = await api('/prices', { method: 'PUT', body: list });
      $('#pt').innerHTML = '<tr><th>Gültig ab</th><th>Bezug ct/kWh</th><th>Grundpreis €/Monat</th><th></th></tr>' + saved.map(pr).join(''); $('#net').checked = false; flash($('#mP'), 'Gespeichert');
    } catch (x) { flash($('#mP'), x.message); }
    if (id === 'saveS') try { const iv = $('#inv').value.trim(); await api('/settings', { method: 'PUT', body: { feed_ct: dec($('#feed').value), invest_eur: iv === '' ? null : dec(iv) } }); flash($('#mS'), 'Gespeichert'); } catch (x) { flash($('#mS'), x.message); }
    if (id === 'disc') return deviceWindow(cr);
    if (id === 'saveC') try { const trs = [...$('#ct').querySelectorAll('tr')].slice(1); const saved = await api('/consumers', { method: 'PUT', body: trs.map(tr => { const [n, m, f, c] = [...tr.querySelectorAll('input')].map(i => i.value); return { id: tr.dataset.id ? +tr.dataset.id : undefined, name: n, measurement: m, field: f, color: c, iob_id: tr.dataset.iob || null }; }) }); trs.forEach(tr => tr.remove()); $('#ct').insertAdjacentHTML('beforeend', saved.map(cr).join('')); flash($('#mC'), 'Gespeichert'); } catch (x) { flash($('#mC'), x.message); }
    if (id === 'saveN') try {
      const c = await api('/connection', { method: 'PUT', body: { url: $('#cUrl').value, org: $('#cOrg').value, bucket: $('#cBkt').value, token: $('#cTok').value } });
      $('#cTok').value = ''; $('#cTok').placeholder = c.tokenSet ? 'gespeichert, leer lassen zum Behalten' : 'noch kein Token';
      $('#mN').textContent = 'Gespeichert, teste Verbindung …';
      try { const sc = await api('/schema'), n = Object.values(sc.found).reduce((a, f) => a + f.length, 0); flash($('#mN'), `Gespeichert. Verbindung klappt (${n} Messreihen gefunden).`, 10000); } catch (x) { flash($('#mN'), 'Gespeichert, aber die Verbindung klappt nicht: ' + x.message, 10000); }
    } catch (x) { flash($('#mN'), x.message); }
    if (id === 'savePw') try { await api('/password', { method: 'PUT', body: { current: $('#pOld').value, password: $('#pNew').value } }); $('#pOld').value = $('#pNew').value = ''; flash($('#mW'), 'Passwort geändert'); } catch (x) { flash($('#mW'), x.message); }
    if (id === 'updNow') return updateNow(g);
    if (id === 'iCopy' || id === 'iDl') try {
      const r = await fetch('/api/iob/script?url=' + encodeURIComponent($('#iUrl').value.trim()));
      const text = await r.text(); if (!r.ok) throw new Error((() => { try { return JSON.parse(text).error; } catch { return text; } })());
      if (id === 'iDl') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/javascript' })); a.download = 'solarpilot-bote.js'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); flash($('#mI'), 'Heruntergeladen'); }
      else {
        const t = $('#iTxt'); t.value = text; t.style.display = 'block'; t.select();
        let ok = false; try { ok = document.execCommand('copy'); } catch { /* nicht erlaubt */ }
        if (!ok && navigator.clipboard) try { await navigator.clipboard.writeText(text); ok = true; } catch { /* nur über https */ }
        flash($('#mI'), ok ? 'Kopiert. In ioBroker in ein neues JavaScript einfügen.' : 'Kopieren ging nicht automatisch: Text unten markieren und kopieren.', 8000);
        if (ok) t.style.display = 'none';
      }
    } catch (x) { flash($('#mI'), x.message, 8000); }
    if (id === 'iTokS' || id === 'iTokC') try {
      if (id === 'iTokS' && !$('#iTok').value.trim()) throw new Error('Bitte zuerst den Token einfügen');
      const i = await api('/iob/token', { method: 'PUT', body: id === 'iTokC' ? { clear: true } : { token: $('#iTok').value } }); $('#iTok').value = ''; renderIob(i);
      flash($('#mI'), id === 'iTokC' ? 'Eigener Token entfernt, das Skript nimmt wieder den SolarPilot-Token.' : 'Gespeichert. Das Skript holt ihn in 10 Sekunden ab, nach spätestens einer Minute sollte der Fehler weg sein.', 10000);
    } catch (x) { flash($('#mI'), x.message); }
    if (id === 'iKey') {
      if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Wirklich? Altes Skript hört dann auf'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'Neuen Schlüssel erzeugen'; } }, 6000); return; }
      try { renderIob(await api('/iob/key', { method: 'POST', body: {} })); delete b.dataset.sure; b.textContent = 'Neuen Schlüssel erzeugen'; flash($('#mI'), 'Neuer Schlüssel erzeugt. Skript jetzt neu kopieren und in ioBroker ersetzen.', 10000); } catch (x) { flash($('#mI'), x.message); }
    }
    if (id === 'chk') { $('#sch').textContent = 'Prüfe …'; try { const s = await api('/schema'); $('#sch').textContent = 'Erwartet: ' + s.expected.join(', ') + '\n\nGefunden:\n' + Object.entries(s.found).map(([m, f]) => m + ': ' + f.join(', ')).join('\n'); } catch (x) { $('#sch').textContent = x.message; } }
  };
}
// ---------- Anlage und Prognose (Einstellungen) ----------
const AZ = [[0, 'Süd'], [45, 'Südwest'], [90, 'West'], [135, 'Nordwest'], [180, 'Nord'], [-135, 'Nordost'], [-90, 'Ost'], [-45, 'Südost']];
const ANLAGE = `<div class="card tbl"><div class="k">Standort</div><p class="muted">Für die Prognose muss SolarPilot wissen, wo die Anlage steht. Ort oder Postleitzahl eingeben, „Suchen“ drücken und den richtigen Ort antippen. Der Ort reicht, die genaue Adresse ist nicht nötig.</p>
    <div class="row"><input id="aQ" placeholder="z. B. 12345 oder Musterstadt" autocomplete="off" style="flex:1;min-width:160px"><button class="btn g" id="aFind">Suchen</button></div><div id="aRes"></div>
    <p id="aPlace" class="muted"></p>
    <details><summary class="muted">Koordinaten selbst eintragen (nur falls die Suche nicht klappt)</summary><table class="rs"><tr><td>Breite (z. B. 51,1234)</td><td><input id="aLat" inputmode="decimal"></td></tr><tr><td>Länge (z. B. 7,1234)</td><td><input id="aLon" inputmode="decimal"></td></tr></table></details></div>
  <div class="card tbl"><div class="k">Dachflächen</div><p class="muted">Eine Zeile je Dachseite mit Modulen. Bei einem Ost-West-Dach also zwei Zeilen, eine für Ost und eine für West.</p>
    <table id="pl" class="rs"><tr><th>Name</th><th>Neigung in Grad</th><th>Ausrichtung</th><th>Leistung in kWp</th><th></th></tr></table>
    <p class="row"><button class="btn g" id="addPl">+ Dachfläche</button></p>
    <div class="muted hlp"><p><b>Neigung:</b> wie schräg die Module stehen. 0 = flach liegend, ein übliches Schrägdach hat 30 bis 45 Grad. Unsicher? 35 eintragen.</p>
    <p><b>Ausrichtung:</b> die Himmelsrichtung, in die die Module schauen.</p>
    <p><b>Leistung (kWp):</b> die Spitzenleistung der Module auf dieser Fläche. Steht in der Rechnung oder im Angebot des Installateurs. Sonst: Anzahl der Module × Watt pro Modul (steht auf dem Datenblatt, z. B. 400 W) ÷ 1000. Beispiel: 20 Module × 400 W = 8 kWp.</p></div>
    <p class="row"><button class="btn" id="saveA">Speichern und Prognose abrufen</button><span id="mA" class="muted"></span></p></div>
  <div class="card"><div class="k">Prognose</div><div id="aSt" class="muted">Lade …</div><p class="row"><button class="btn g" id="aNow">Jetzt abrufen</button><span id="mA2" class="muted"></span></p>
    <details><summary>Wie funktioniert das?</summary><p class="muted">Eigene Prognose: SolarPilot holt stündlich die Wettervorhersage von Open-Meteo (kostenlos, ohne Anmeldung; für Deutschland vom Deutschen Wetterdienst, in Viertelstunden) und rechnet sie auf deine Dachflächen um. Aus früheren Vorhersagen und deinen echten Messwerten lernt es, wie viel bei deiner Anlage wirklich ankommt (Schatten je Sonnenstand, trübes Wetter, Schnee), jede Nacht neu. Zum Vergleich läuft Forecast.Solar weiter (tagsüber höchstens alle 2 Stunden, je Dachfläche ein Abruf).</p></details></div>`;
const plRow = (p = {}) => `<tr><td data-l="Name"><input value="${esc(p.name || '')}" placeholder="z. B. Süddach"></td><td data-l="Neigung in Grad"><input inputmode="decimal" value="${p.dec == null ? '' : String(p.dec).replace('.', ',')}" placeholder="35"></td><td data-l="Ausrichtung"><select>${(AZ.some(([v]) => v === p.az) || p.az == null ? AZ : [...AZ, [p.az, p.az + ' Grad']]).map(([v, n]) => `<option value="${v}"${v === (p.az ?? 0) ? ' selected' : ''}>${n}</option>`).join('')}</select></td><td data-l="Leistung in kWp"><input inputmode="decimal" value="${p.kwp == null ? '' : String(p.kwp).replace('.', ',')}"></td><td><button class="btn g">✕</button></td></tr>`;
let aSite = null;
function aPlace() {
  const el = $('#aPlace'); if (!el) return;
  el.innerHTML = aSite?.lat != null ? `Gewählt: <b>${esc(aSite.place || 'eigene Koordinaten')}</b> (Breite ${num(aSite.lat, 4)}, Länge ${num(aSite.lon, 4)})` : 'Noch kein Standort gewählt.';
  $('#aLat').value = aSite?.lat != null ? String(aSite.lat).replace('.', ',') : ''; $('#aLon').value = aSite?.lon != null ? String(aSite.lon).replace('.', ',') : '';
}
// Prognose-Stand im Reiter Anlage: oben Tabelle (eigene neben Forecast.Solar) und Treffsicherheit, Details zum Aufklappen.
function renderFcStatus(i) {
  const el = $('#aSt'); if (!el) return;
  if (!i.configured) { el.innerHTML = 'Noch nicht eingerichtet: Standort und mindestens eine Dachfläche eintragen und speichern.'; return; }
  const o = i.own || {}, m = o.model, fsD = i.fsDays || [], owD = o.days || [];
  const dates = [...new Set([...owD, ...fsD].map(d => d.date))].sort().slice(0, 3);
  const name = d => d === i.today ? 'Heute' : d === addDay(i.today, 1) ? 'Morgen' : new Date(d + 'T12:00').toLocaleDateString('de-DE', { weekday: 'long' });
  const val = (list, d) => { const x = list.find(y => y.date === d); return x ? num(x.kwh) : '–'; };
  const time = t => t ? new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '–';
  const kwh = v => v == null ? '–' : num(v);
  // Heute: die Morgen-Prognose (bleibt den ganzen Tag gleich), sonst die neueste Vorhersage.
  const mo = i.acc?.morning || {}, cell = (list, d, src) => d === i.today && mo[src] != null ? num(mo[src]) : val(list, d);
  const table = dates.length ? `<table class="fct"><tr><th>kWh</th><th>Eigene</th><th>Forecast.Solar</th><th>Echt</th></tr>${dates.map(d => `<tr><td>${name(d)}</td><td>${cell(owD, d, 'own')}</td><td>${cell(fsD, d, 'fs')}</td><td>${d === i.today && i.actualToday != null ? kwh(i.actualToday) + '<small class="muted"> bis jetzt</small>' : ''}</td></tr>`).join('')}<tr class="muted"><td>Abruf</td><td>${time(o.lastOk)}</td><td>${time(i.fsLastOk ?? i.lastOk)}</td><td></td></tr></table>` : '';
  const a = i.acc || {}, hist = a.hist || [];
  // Vergleich der letzten Tage: Morgen-Prognose (5–10 Uhr) je Quelle neben dem echten Ertrag, die nähere grün.
  const hit = (x, k) => x[k] != null && ['own', 'fs'].every(q => q === k || x[q] == null || Math.abs(x[k] - x.act) <= Math.abs(x[q] - x.act)) ? ' class="ok"' : '';
  const histT = hist.length ? `<table class="fct"><tr><th>Bisher</th><th>Eigene</th><th>Forecast.Solar</th><th>Echt</th></tr>${hist.map(x => `<tr><td>${new Date(x.date + 'T12:00').toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' }).replace('.,', '')}</td><td${hit(x, 'own')}>${kwh(x.own)}</td><td${hit(x, 'fs')}>${kwh(x.fs)}</td><td>${kwh(x.act)}</td></tr>`).join('')}</table><p class="muted" style="margin-top:0">Prognose jeweils vom Morgen des Tages (auch bei „Heute“), grün = näher am echten Ertrag.</p>` : '';
  const acc = a.own || a.fs ? `${histT}<p><b>Treffsicherheit</b> (letzte 30 Tage, kleiner ist besser): ${[a.own && `eigene ${num(a.own.pct, 0)} %`, a.fs && `Forecast.Solar ${num(a.fs.pct, 0)} %`].filter(Boolean).join(' · ')}</p>` : '<p class="muted">Vergleich mit dem echten Ertrag: wird ab morgen früh gesammelt.</p>';
  const month = m?.month ? new Date(2000, m.month - 1, 1).toLocaleDateString('de-DE', { month: 'long' }) : '';
  const learned = !m ? `<p class="muted">Eigene Prognose: ${o.learning ? 'lernt gerade aus deinen Messwerten (einige Minuten).' : 'noch nicht gelernt. Startet, sobald alle Messwerte geladen sind.'}</p>`
    : `<details><summary>Was die eigene Prognose gelernt hat</summary><ul class="fcu">
      <li>Aus ${m.days} Tagen deiner Anlage, zuletzt ${dt(m.at)}.</li>
      <li>Rückblickend im Schnitt ${num(m.err, 0)} % neben der echten Tagessumme.</li>
      ${m.mbias != null ? `<li>Jahreszeit (${month}): ${Math.abs(m.mbias) < 3 ? 'kein Ausgleich nötig.' : `die reine Wetter-Rechnung lag früher ${num(Math.abs(m.mbias), 0)} % zu ${m.mbias > 0 ? 'hoch' : 'niedrig'}, wird ausgeglichen.`}</li>` : ''}
      <li>${m.shade ? `Schatten bei ${m.shade} Sonnenständen erkannt.` : 'Kein nennenswerter Schatten.'}</li>
      <li>${m.snow != null ? `Bei Schnee kommen etwa ${num(m.snow * 100, 0)} % der üblichen Erzeugung.` : 'Für Schnee noch zu wenige Beispiele.'}</li></ul></details>`;
  const errs = [o.error && 'Eigene Prognose: ' + o.error, (i.fsError ?? i.error) && 'Forecast.Solar: ' + (i.fsError ?? i.error)].filter(Boolean).map(e => `<div class="warn">${esc(e)}</div>`).join('')
    + (i.blockedUntil ? `<div class="muted">Forecast.Solar lässt wieder Abrufe zu ab ${time(i.blockedUntil)}.</div>` : '');
  el.innerHTML = table + acc + errs + learned;
}
async function anlageCard(g) {
  try {
    const i = await api('/forecast'); if (g !== gen) return;
    aSite = i.site ? { ...i.site } : null; aPlace();
    $('#pl').insertAdjacentHTML('beforeend', (i.site?.planes?.length ? i.site.planes : [{}]).map(plRow).join(''));
    renderFcStatus(i);
  } catch (x) { if (g === gen && $('#aSt')) $('#aSt').innerHTML = `<div class="err">${esc(x.message)}</div>`; }
}
async function anlageClick(b) {
  const id = b.id, dec = s => Number(String(s).trim().replace(',', '.'));
  if (b.textContent === '✕') return b.closest('tr').remove();
  if (id === 'addPl') return $('#pl').insertAdjacentHTML('beforeend', plRow({}));
  if (id === 'aFind') {
    const q = $('#aQ').value.trim(), out = $('#aRes'); out.innerHTML = '<div class="muted">Suche …</div>';
    try {
      const list = await api('/forecast/geocode?q=' + encodeURIComponent(q));
      out.innerHTML = list.length ? list.map((x, k) => `<button class="cand pl" data-k="${k}" style="width:100%;background:none;color:inherit;text-align:left"><span style="flex:1;min-width:0;overflow-wrap:anywhere"><b>${esc(x.name)}</b> <span class="muted">${esc(x.region)}</span></span></button>`).join('') : '<div class="muted">Nichts gefunden. Anders schreiben oder nur den Ort eingeben.</div>';
      out._list = list;
    } catch (x) { out.innerHTML = `<div class="err">${esc(x.message)}</div>`; }
    return;
  }
  if (b.dataset.k != null && b.closest('#aRes')) { const x = $('#aRes')._list[+b.dataset.k]; aSite = { ...aSite, place: `${x.name} (${x.region})`, lat: x.lat, lon: x.lon }; $('#aRes').innerHTML = ''; aPlace(); return; }
  if (id === 'saveA') try {
    const la = $('#aLat').value.trim(), lo = $('#aLon').value.trim();
    if (la && lo && (dec(la) !== aSite?.lat || dec(lo) !== aSite?.lon)) aSite = { place: 'eigene Koordinaten', lat: dec(la), lon: dec(lo) };
    if (aSite?.lat == null) throw new Error('Bitte zuerst den Standort suchen und antippen');
    const planes = [...$('#pl').querySelectorAll('tr')].slice(1).map(r => { const [n, d, k] = r.querySelectorAll('input'); return { name: n.value.trim(), dec: d.value.trim() === '' ? 35 : dec(d.value), az: Number(r.querySelector('select').value), kwp: dec(k.value) }; });
    if (planes.some(p => !(p.kwp > 0))) throw new Error('Bitte bei jeder Dachfläche die Leistung in kWp eintragen');
    $('#mA').textContent = 'Speichere und rufe ab …';
    const i = await api('/forecast/site', { method: 'PUT', body: { place: aSite.place, lat: aSite.lat, lon: aSite.lon, planes } });
    flash($('#mA'), 'Gespeichert. Die Prognose kommt in wenigen Sekunden.', 8000); renderFcStatus(i);
    setTimeout(async () => { try { renderFcStatus(await api('/forecast')); } catch { /* egal */ } }, 8000);
  } catch (x) { flash($('#mA'), x.message, 8000); }
  if (id === 'aNow') try { $('#mA2').textContent = 'Rufe ab …'; await api('/forecast/refresh', { method: 'POST', body: {} }); renderFcStatus(await api('/forecast')); flash($('#mA2'), 'Fertig'); } catch (x) { flash($('#mA2'), x.message, 8000); }
}
// ---------- ioBroker (Einstellungen) ----------
const sleep = ms => new Promise(ok => setTimeout(ok, ms));
const dpCell = id => `<div class="dpid">${id ? esc(id) : '<span class="muted">– (eigene Quelle)</span>'}</div><button class="btn g sm" data-pick>Datenpunkt ${id ? 'ändern' : 'wählen'} …</button>`;
async function iobCard(g) {
  try { const i = await api('/iob'); if (g === gen) renderIob(i); } catch (x) { if (g === gen && $('#iobSt')) $('#iobSt').innerHTML = `<div class="err">${esc(x.message)}</div>`; }
  if (g === gen) timers.push(setTimeout(() => iobCard(g), 10000));
}
function renderIob(i) {
  const el = $('#iobSt'); if (!el) return;
  const l = i.last, age = l ? Math.round((Date.now() - l.at) / 1000) : null, s = l?.stats;
  let h = !l ? `<div class="warn">Das SolarPilot-Skript hat sich seit dem Start von SolarPilot (${dt(i.since)}) noch nicht gemeldet. Ist es in ioBroker eingerichtet und gestartet?</div>`
    : age > 60 ? `<div class="warn">Letzte Meldung des Skripts vor ${Math.round(age / 60)} min. Läuft ioBroker und das Skript?</div>`
    : `<p>Skript verbunden (letzte Meldung vor ${age} s).${s?.at ? ` Schreibt ${s.written} von ${s.total} Datenpunkten in die InfluxDB.` : ' Noch keine Werte geschrieben (es schreibt einmal pro Minute).'}</p>`;
  if (l && l.version < i.scriptVersion) h += `<div class="warn">Es gibt eine neuere Version des Skripts. Bitte unten neu kopieren und in ioBroker ersetzen.</div>`;
  if (s?.error) h += `<div class="err">${esc(s.error)}</div>`;
  if (s?.skipped?.length) h += `<div class="muted">Übersprungen: ${s.skipped.map(esc).join('; ')}</div>`;
  h += `<div class="muted" style="margin-top:4px">Geräteliste: ${i.candidatesAt ? 'Stand ' + dt(i.candidatesAt) : 'noch keine'} · Objektbaum: ${i.treeCount ? `${i.treeCount} Datenpunkte, Stand ${dt(i.treeAt)}` : 'noch keiner'}</div>`;
  el.innerHTML = h;
  const t = $('#iTok'); if (t) t.placeholder = i.writeTokenSet ? 'Schreib-Token gespeichert, leer lassen zum Behalten' : 'nicht gesetzt (Token von oben wird genommen)';
}
function openModal(title, html) {
  closeModal();
  const m = document.createElement('div'); m.id = 'modal'; m.className = 'modal';
  m.innerHTML = `<div class="card mbox"><div class="row" style="margin-bottom:8px"><div class="k" style="flex:1">${esc(title)}</div><button class="btn g" data-x>✕</button></div><div class="mb2">${html}</div></div>`;
  m.onclick = e => { if (e.target === m || e.target.closest('[data-x]')) closeModal(); };
  document.body.appendChild(m); document.body.style.overflow = 'hidden';
  return m.querySelector('.mb2');
}
function closeModal() { $('#modal')?.remove(); document.body.style.overflow = ''; }
const tableRows = () => [...$('#ct').querySelectorAll('tr')].slice(1);
// Auswahlfenster: ioBroker sucht frisch nach Geräten, nichts ist vorab angehakt.
async function deviceWindow(cr) {
  const box = openModal('Geräte aus ioBroker', '<p class="muted">Frage ioBroker nach Geräten … (dauert bis zu 15 Sekunden)</p>');
  let c, fresh = false;
  try {
    const { requested } = await api('/iob/scan', { method: 'POST', body: {} });
    for (const until = Date.now() + 30e3; ;) {
      c = await api('/iob/candidates'); if (!box.isConnected) return;
      if (c.at && c.at >= requested) { fresh = true; break; }
      if (Date.now() > until) break;
      await sleep(1500);
    }
  } catch (x) { box.innerHTML = `<div class="err">${esc(x.message)}</div>`; return; }
  const have = new Set(tableRows().flatMap(tr => [tr.dataset.iob, 'm:' + tr.querySelectorAll('input')[1].value]));
  const list = c.list.map(x => ({ ...x, inTable: have.has(x.id) || have.has('m:' + x.m) }));
  const dev = {}; list.forEach(x => { dev[x.device] = (dev[x.device] || 0) + 1; });
  const label = x => dev[x.device] > 1 && x.name && x.name !== x.device ? `${x.device} ${x.name}` : (x.device || x.name || x.id);
  const row = x => `<label class="cand${x.inTable ? ' off' : ''}"><input type="checkbox" value="${esc(x.id)}"${x.inTable ? ' checked disabled title="Schon dabei. Entfernen geht in der Verbraucher-Liste mit ✕."' : ''}><span class="cn"><b>${esc(label(x))}</b><br><span class="muted">${esc(x.id)}</span></span><span class="n">${x.offline ? '<span class="muted">offline</span>' : x.val == null ? '–' : num(x.val, 1) + ' W'}${x.inTable ? `<br><span class="muted">schon dabei${x.used ? ': ' + esc(x.used) : ''}</span>` : ''}</span></label>`;
  const group = arr => { const by = {}; arr.forEach(x => { const a = x.id.split('.').slice(0, 2).join('.'); (by[a] ||= []).push(x); }); return Object.entries(by).sort().map(([a, xs]) => `<div class="k" style="margin:10px 0 2px">${esc(a)}</div>` + xs.sort((p, q) => label(p).localeCompare(label(q), 'de')).map(row).join('')).join(''); };
  const sure = list.filter(x => x.sure), unsure = list.filter(x => !x.sure);
  box.innerHTML = (fresh ? '' : `<div class="warn">ioBroker hat nicht geantwortet. Läuft das SolarPilot-Skript in ioBroker? ${c.at ? `Unten steht die Liste vom ${dt(c.at)}.` : ''}</div>`)
    + (sure.length ? `<p class="muted">Gefunden: Datenpunkte, die ioBroker selbst als Leistung in Watt kennzeichnet. Anhaken, was du zusätzlich sehen willst. Schon vorhandene Geräte sind bereits angehakt.</p>${group(sure)}` : '<p class="muted">Keine Leistungs-Datenpunkte gefunden.</p>')
    + (unsure.length ? `<details style="margin-top:12px"><summary class="muted">Unsichere Treffer (${unsure.length}): heißen nach Leistung, sind in ioBroker aber nicht so gekennzeichnet. Bitte genau prüfen.</summary>${group(unsure)}</details>` : '')
    + `<p class="row" style="margin-top:12px"><button class="btn" id="cOk">Ausgewählte übernehmen</button><span class="muted">Danach Namen prüfen und „Speichern“ drücken.</span></p>`;
  box.querySelector('#cOk').onclick = () => {
    const pick = [...box.querySelectorAll('input:checked:not(:disabled)')].map(i => list.find(x => x.id === i.value));
    const n0 = tableRows().length;
    pick.forEach((x, k) => $('#ct').insertAdjacentHTML('beforeend', cr({ name: label(x), measurement: x.m, field: 'power', iob_id: x.id, color: CCOL[(n0 + k) % CCOL.length] })));
    closeModal(); if (pick.length) flash($('#mC'), `${pick.length} Gerät(e) übernommen, bitte prüfen und speichern`, 8000);
  };
}
// Objektbaum: Ebenen aufklappen oder suchen; nur Watt-Datenpunkte (oder ohne Einheit) sind wählbar.
async function pickDatapoint(tr) {
  const ins = tr.querySelectorAll('input'), foreign = !tr.dataset.iob && ins[1].value;
  const box = openModal('Datenpunkt wählen', `${foreign ? '<div class="warn">Die Werte dieses Verbrauchers kommen bisher aus einer anderen Quelle (zum Beispiel einem eigenen Skript). Wählst du hier einen Datenpunkt, schreibt ab dann das SolarPilot-Skript in dieselbe Messreihe. Das andere Skript dann stoppen, sonst schreiben beide.</div>' : ''}
    <input id="tq" placeholder="Suchen nach Name oder ID …" autocapitalize="off"><div id="tree" class="tree"><p class="muted">Lade …</p></div>
    <p class="row"><button class="btn g" id="treeRe">Objektbaum neu einlesen</button><span id="mT" class="muted"></span></p>`);
  const okUnit = u => u === 'W' || u === 'kW' || u === '';
  const leaf = x => `<li><button class="leaf${okUnit(x.unit) ? '' : ' off'}" data-leaf='${esc(JSON.stringify(x))}'${okUnit(x.unit) ? '' : ' disabled title="Nur Datenpunkte in Watt"'}>${esc(x.id.split('.').pop())}${x.dev || x.name ? ` <span class="muted">${esc([x.dev, x.name].filter(Boolean).join(' · '))}</span>` : ''} <span class="muted">${esc(x.unit)}</span>${x.id === tr.dataset.iob ? ' ✓' : ''}</button></li>`;
  const items = d => d.items.map(x => x.prefix ? `<li><button class="fold" data-p="${esc(x.prefix)}">▸ ${esc(x.label)} <span class="muted">${x.dev ? esc(x.dev) + ' ' : ''}(${x.count})</span></button><ul hidden></ul></li>` : leaf(x)).join('');
  const root = async () => {
    const d = await api('/iob/tree'); if (!box.isConnected) return;
    box.querySelector('#tree').innerHTML = d.items.length ? `<ul>${items(d)}</ul>` : '<p class="muted">Noch kein Objektbaum da. Läuft das SolarPilot-Skript in ioBroker? Sonst „Objektbaum neu einlesen“ drücken.</p>';
  };
  // Aktuellen Datenpunkt aufgeklappt zeigen.
  const openPath = async id => { if (!id) return; const parts = id.split('.'); for (let k = 2; k < parts.length; k++) { const b = box.querySelector(`[data-p="${CSS.escape(parts.slice(0, k).join('.') + '.')}"]`); if (b) await toggle(b, true); } };
  const toggle = async (b, open) => {
    const ul = b.nextElementSibling; if (open && !ul.hidden) return;
    if (!ul.dataset.done) { ul.innerHTML = items(await api('/iob/tree?prefix=' + encodeURIComponent(b.dataset.p))); ul.dataset.done = '1'; }
    ul.hidden = !ul.hidden; b.textContent = b.textContent.replace(/^[▸▾]/, ul.hidden ? '▸' : '▾');
  };
  try { await root(); await openPath(tr.dataset.iob); } catch (x) { box.querySelector('#tree').innerHTML = `<div class="err">${esc(x.message)}</div>`; }
  let qt = 0;
  box.querySelector('#tq').oninput = e => { clearTimeout(qt); qt = setTimeout(async () => {
    const q = e.target.value.trim();
    try { if (!q) return root(); const d = await api('/iob/tree?q=' + encodeURIComponent(q)); box.querySelector('#tree').innerHTML = d.items.length ? `<ul>${d.items.map(leaf).join('')}</ul>${d.more ? '<p class="muted">Nur die ersten 200 Treffer, bitte genauer suchen.</p>' : ''}` : '<p class="muted">Nichts gefunden.</p>'; } catch (x) { flash(box.querySelector('#mT'), x.message); }
  }, 300); };
  box.onclick = async e => {
    const f = e.target.closest('.fold'), l = e.target.closest('.leaf');
    if (f) return toggle(f).catch(x => flash(box.querySelector('#mT'), x.message));
    if (l && !l.disabled) {
      const x = JSON.parse(l.dataset.leaf);
      tr.dataset.iob = x.id; tr.querySelector('.dp').innerHTML = dpCell(x.id);
      if (!ins[1].value) ins[1].value = x.m; if (!ins[2].value) ins[2].value = 'power'; if (!ins[0].value) ins[0].value = x.dev || x.name || x.id;
      closeModal(); flash($('#mC'), 'Datenpunkt geändert, bitte speichern', 8000);
    }
    if (e.target.id === 'treeRe') try {
      const m = box.querySelector('#mT'); m.textContent = 'Warte auf ioBroker …';
      const { requested } = await api('/iob/tree', { method: 'POST', body: {} });
      for (const until = Date.now() + 60e3; Date.now() < until && box.isConnected;) { await sleep(2000); const i = await api('/iob'); if (i.treeAt >= requested) { await root(); return flash(m, `Neu eingelesen (${i.treeCount} Datenpunkte)`); } }
      if (box.isConnected) flash(m, 'ioBroker hat nicht geantwortet. Läuft das SolarPilot-Skript?', 8000);
    } catch (x) { flash(box.querySelector('#mT'), x.message); }
  };
}

// ---------- Update (Einstellungen) ----------
const dt = s => s ? new Date(s).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'noch nie';
async function updateCard(g) {
  try {
    let u = await api('/update'); if (g !== gen) return; renderUpdate(u);
    // Gespeichertes Ergebnis kann Stunden alt sein: beim Öffnen gleich frisch nachsehen (höchstens alle 10 Minuten).
    if (u.enabled && !(Date.now() - Date.parse(u.lastCheck || 0) < 10 * 60e3)) { u = await api('/update', { method: 'POST', body: { action: 'check' } }); if (g === gen) renderUpdate(u); }
  }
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
  main.innerHTML = `<form class="login card" method="post" action="#"><div class="k">Ersteinrichtung</div><p class="muted">Willkommen bei SolarPilot. Bitte einmalig ein Passwort für den Einstellungsbereich wählen und die Zugangsdaten der InfluxDB eintragen. Beides wird in SolarPilot gespeichert und später in den Einstellungen änderbar.</p>
    <label class="muted">Benutzername (bleibt immer „admin“)</label><input name="username" value="admin" autocomplete="username" autocapitalize="off" readonly>
    <label class="muted">Passwort (mind. 6 Zeichen)</label><input type="password" name="password" autocomplete="new-password">
    <label class="muted">InfluxDB-Adresse</label><input name="url" value="http://192.168.178.27:8086" autocapitalize="off">
    <label class="muted">Organisation</label><input name="org" placeholder="Organisation" autocapitalize="off">
    <label class="muted">Bucket</label><input name="bucket" placeholder="Bucket" autocapitalize="off">
    <label class="muted">Token</label><input type="password" name="token" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true">
    <button class="btn">Einrichten</button><div id="e" class="err" style="display:none"></div></form>`;
  main.querySelector('form').onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    try { await api('/setup', { method: 'POST', body: { password: f.password.value, url: f.url.value, org: f.org.value, bucket: f.bucket.value, token: f.token.value } }); me = await api('/me'); location.hash = 'preise'; route(); } catch (x) { const el = $('#e'); el.style.display = 'block'; el.textContent = x.message; }
  };
}
function viewLogin() {
  if (me.setupNeeded) return viewSetup();
  main.innerHTML = `<form class="login card" method="post" action="#"><div class="k">Anmelden</div><input name="username" value="admin" autocomplete="username" autocapitalize="off" aria-label="Benutzername"><input type="password" name="password" placeholder="Passwort" autocomplete="current-password"><button class="btn">Anmelden</button><div id="e" class="err" style="display:none"></div></form>`;
  main.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    try { await api('/login', { method: 'POST', body: { password: e.target.password.value } }); me = await api('/me'); route(); } catch (x) { const el = $('#e'); el.style.display = 'block'; el.textContent = x.message; }
  };
}

// ---------- Routing ----------
const views = { '': viewHome, verbraucher: viewConsumers, finanzen: viewFinance, vergleich: viewCompare, preise: viewAdmin };
async function route() {
  clearTimers(); closeModal(); charts = []; gen++; main.onclick = null; main.onchange = null;
  const h = location.hash.slice(1);
  const ICON = { '': '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', verbraucher: '<path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4"/>', finanzen: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5a4 4 0 1 0 0 7M7 10.5h6M7 13.5h6"/>', vergleich: '<path d="M3 3v18h18M7 15l4-5 3 3 5-7"/>', preise: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>', lo: '<path d="M9 21H5V3h4M16 17l5-5-5-5M21 12H9"/>' };
  ICON.more = '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>';
  const ni = (k, v, cls = '') => `<a href="#${k === 'lo' ? '' : k}" class="${h === k ? 'on' : ''} ${cls}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg><span>${v}</span></a>`;
  const main5 = [['', 'Übersicht'], ['verbraucher', 'Verbraucher'], ['finanzen', 'Finanzen'], ['vergleich', 'Vergleich']];
  // Am Handy: Einstellungen und Abmelden stecken im Menüpunkt „Mehr“, am PC stehen sie wie vorher in der Leiste.
  $('#nav').innerHTML = main5.map(([k, v]) => ni(k, v)).join('') + ni('preise', 'Einstellungen', 'dm') + (me.admin ? ni('lo', 'Abmelden', 'dm lo') : '')
    + `<a href="#" id="more" class="mm${h === 'preise' ? ' on' : ''}"><svg viewBox="0 0 24 24" fill="currentColor">${ICON.more}</svg><span>Mehr</span></a><div id="mmenu" hidden>${ni('preise', 'Einstellungen')}${me.admin ? ni('lo', 'Abmelden', 'lo') : ''}</div>`;
  if (me.setupNeeded) return viewSetup();
  if (!me.admin && me.loginRequired && h !== 'preise') return viewLogin();
  (views[h] || viewHome)();
}
$('#nav').addEventListener('click', async e => {
  if (e.target.closest('#more')) { e.preventDefault(); $('#mmenu').hidden = !$('#mmenu').hidden; return; }
  if ($('#mmenu')) $('#mmenu').hidden = true;
  if (e.target.closest('.lo')) { e.preventDefault(); await api('/logout', { method: 'POST' }); me.admin = false; location.hash = ''; route(); }
});
document.addEventListener('pointerdown', e => { const m = $('#mmenu'); if (m && !m.hidden && !e.target.closest('#nav')) m.hidden = true; });
addEventListener('hashchange', route);
// Scroll-Position je Ansicht merken (nur in diesem Tab) und nach dem Neuladen (F5) wiederherstellen, sobald die Seite hoch genug ist.
const SCROLL = 'sp:scroll', scrollMap = () => { try { return JSON.parse(sessionStorage.getItem(SCROLL)) || {}; } catch { return {}; } };
let scrollT = 0;
addEventListener('scroll', () => { clearTimeout(scrollT); scrollT = setTimeout(() => { try { sessionStorage.setItem(SCROLL, JSON.stringify({ ...scrollMap(), [location.hash]: Math.round(scrollY) })); } catch { /* kein Speicher */ } }, 150); }, { passive: true });
function restoreScroll() {
  const y = scrollMap()[location.hash]; if (!y) return;
  let stop = false; const cancel = () => { stop = true; };
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(ev => addEventListener(ev, cancel, { once: true, passive: true }));
  const until = Date.now() + 10000;
  const tick = () => {
    if (stop) return;
    if (document.documentElement.scrollHeight - innerHeight >= y - 2) { scrollTo(0, y); if (Math.abs(scrollY - y) < 3) return; }
    if (Date.now() < until) setTimeout(tick, 100);
  };
  tick();
}
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
me = await fetch('/api/me').then(r => r.json()).catch(() => ({ admin: false, loginRequired: true }));
route();
restoreScroll();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');

// Vollbild-Knopf: nur wo der Browser es erlaubt (iPhone-Safari nicht).
if (document.documentElement.requestFullscreen) {
  const fs = document.createElement('button'); fs.id = 'fs'; fs.title = 'Vollbild an/aus'; fs.textContent = '⛶';
  fs.onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});
  document.querySelector('header').appendChild(fs);
}
