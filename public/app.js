const $ = s => document.querySelector(s), main = $('#main'), tip = $('#tip');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 1) => v == null ? '–' : v.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = v => v == null ? '–' : v.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
let me = { admin: false }, timers = [], state = { range: 'day', date: new Date().toLocaleDateString('sv-SE') };

async function api(path, opt = {}) {
  const r = await fetch('/api' + path, { ...opt, headers: { 'Content-Type': 'application/json' }, body: opt.body ? JSON.stringify(opt.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/login') { me.admin = false; route(); throw new Error('Login nötig'); }
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const clearTimers = () => { timers.forEach(clearInterval); timers = []; };

// ---------- Diagramm: Linien mit Fläche, Tooltip per Maus/Touch ----------
function lineChart(el, { labels, series, unit, h = 240, fmt = v => num(v, 2) }) {
  const W = 560, L = 44, R = 10, T = 10, B = 24, n = labels.length;
  const all = series.flatMap(s => s.values).filter(v => v != null);
  const max = Math.max(0.1, ...all) * 1.1, x = i => L + (n < 2 ? 0 : i / (n - 1) * (W - L - R)), y = v => h - B - v / max * (h - B - T);
  let g = '';
  for (let i = 0; i <= 4; i++) { const yy = y(max * i / 4); g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#232c47"/><text x="${L - 6}" y="${yy + 4}" fill="#8b95b3" font-size="13" text-anchor="end">${num(max * i / 4, max < 3 ? 1 : 0)}</text>`; }
  const step = Math.ceil(n / 8);
  labels.forEach((l, i) => { if (i % step === 0) g += `<text x="${x(i)}" y="${h - 6}" fill="#8b95b3" font-size="13" text-anchor="middle">${esc(l)}</text>`; });
  for (const s of series) {
    let d = '', pen = false;
    s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
    if (s.area && d) g += `<path d="${d}L${x(n - 1)} ${y(0)}L${x(0)} ${y(0)}Z" fill="${s.color}" opacity=".13"/>`;
    g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-linejoin="round"/>`;
    if (n === 1) s.values.forEach((v, i) => { if (v != null) g += `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${s.color}"/>`; });
  }
  el.innerHTML = `<svg viewBox="0 0 ${W} ${h}">${g}</svg>`;
  const svg = el.firstChild;
  const show = e => {
    const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * W;
    const i = Math.max(0, Math.min(n - 1, Math.round((px - L) / (W - L - R) * (n - 1))));
    tip.textContent = labels[i] + '\n' + series.map(s => `${s.name}: ${s.values[i] == null ? '–' : fmt(s.values[i])} ${unit}`).join('\n');
    tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 12, innerWidth - 190) + 'px'; tip.style.top = Math.max(8, e.clientY - 60) + 'px';
  };
  svg.addEventListener('pointermove', show); svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', () => tip.style.display = 'none');
}
const legend = s => `<div class="muted">${s.map(x => `<span class="dot" style="background:${x.color};margin-left:10px"></span>${esc(x.name)}`).join('')}</div>`;

// ---------- Zeitraum-Auswahl ----------
function shiftDate(date, range, dir) {
  const d = new Date(date + 'T12:00:00');
  if (range === 'day') d.setDate(d.getDate() + dir); else if (range === 'week') d.setDate(d.getDate() + 7 * dir);
  else if (range === 'month') d.setMonth(d.getMonth() + dir); else if (range === 'year') d.setFullYear(d.getFullYear() + dir);
  return d.toLocaleDateString('sv-SE');
}
function title(r) {
  const d = new Date(r.from + 'T12:00:00'), f = o => d.toLocaleDateString('de-DE', o);
  return { day: f({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), week: 'Woche ab ' + f({ day: 'numeric', month: 'long', year: 'numeric' }), month: f({ month: 'long', year: 'numeric' }), year: f({ year: 'numeric' }), all: 'Gesamt seit 2022' }[r.range];
}
function picker(onChange) {
  const names = { day: 'Tag', week: 'Woche', month: 'Monat', year: 'Jahr', all: 'Gesamt' };
  const el = document.createElement('div'); el.className = 'seg';
  el.innerHTML = Object.entries(names).map(([k, v]) => `<button data-r="${k}" class="${state.range === k ? 'on' : ''}">${v}</button>`).join('') + '<span class="sp"></span><button data-d="-1">‹</button><button data-d="0">Heute</button><button data-d="1">›</button>';
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.r) state.range = b.dataset.r;
    else if (b.dataset.d === '0') state.date = new Date().toLocaleDateString('sv-SE');
    else state.date = shiftDate(state.date, state.range, +b.dataset.d);
    onChange();
  };
  return el;
}
function label(b, gran) {
  const d = new Date(gran === 'hour' ? b.key : gran === 'month' ? b.key + '-01T12:00' : gran === 'year' ? b.key + '-01-01T12:00' : b.key + 'T12:00');
  return gran === 'hour' ? d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : gran === 'day' ? d.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' }) : d.toLocaleDateString('de-DE', { month: 'short', year: '2-digit' });
}

// ---------- Ansichten ----------
async function viewHome() {
  main.innerHTML = `<div class="grid" id="tiles"></div><div class="card"><div class="k">Energiefluss</div><div id="flow"></div></div><div class="card" id="chartCard"><div id="pk"></div><div id="ttl" class="k" style="margin:4px 0"></div><div id="ch"></div><div id="lg"></div><div id="msg"></div></div><div class="grid" id="sums"></div>`;
  $('#chartCard').querySelector('#pk').replaceWith(picker(() => viewHome()));
  const liveTick = async () => {
    try {
      const { values: v, ageSec } = await api('/live'), kw = k => v[k] == null ? null : v[k] / 1000;
      const pv = kw('pv'), house = kw('house'), imp = kw('import'), exp = kw('export'), ch = kw('charge'), dis = kw('discharge');
      const bat = ch != null || dis != null ? (ch || 0) - (dis || 0) : null, net = imp != null || exp != null ? (imp || 0) - (exp || 0) : null;
      $('#tiles').innerHTML = `
        <div class="card"><div class="k">Erzeugung</div><div class="v" style="color:var(--pv)">${num(pv, 2)} <small>kW</small></div></div>
        <div class="card"><div class="k">Hausverbrauch</div><div class="v" style="color:var(--house)">${num(house, 2)} <small>kW</small></div></div>
        <div class="card"><div class="k">Akku</div><div class="v" style="color:var(--bat)">${v.soc == null ? '–' : num(v.soc, 0)} <small>% ${bat == null ? '' : bat > 0.02 ? '· lädt ' + num(bat, 2) + ' kW' : bat < -0.02 ? '· entlädt ' + num(-bat, 2) + ' kW' : ''}</small></div></div>
        <div class="card"><div class="k">Netz</div><div class="v" style="color:${net > 0 ? 'var(--grid)' : 'var(--feed)'}">${num(net == null ? null : Math.abs(net), 2)} <small>kW ${net == null ? '' : net > 0.02 ? 'Bezug' : net < -0.02 ? 'Einspeisung' : ''}</small></div></div>`;
      $('#flow').innerHTML = flow({ pv, house, bat, net, soc: v.soc }) + (ageSec == null ? '<div class="warn">Keine Live-Werte der letzten 30 Minuten.</div>' : `<div class="muted">Stand vor ${ageSec} s</div>`);
    } catch (e) { $('#tiles').innerHTML = `<div class="err">Live-Werte: ${esc(e.message)}</div>`; }
  };
  liveTick(); timers.push(setInterval(liveTick, 10000));
  try {
    const r = await api(`/range?range=${state.range}&date=${state.date}`);
    $('#ttl').textContent = title(r);
    const bs = r.buckets, labels = bs.map(b => label(b, r.gran)), isH = r.gran === 'hour';
    const S = [{ name: 'Erzeugung', color: '#fbbf24', values: bs.map(b => b.pv), area: true }, { name: 'Verbrauch', color: '#60a5fa', values: bs.map(b => b.house) }, { name: 'Netzbezug', color: '#f87171', values: bs.map(b => b.import) }, { name: 'Einspeisung', color: '#a78bfa', values: bs.map(b => b.export) }];
    if (!bs.length) $('#ch').innerHTML = '<div class="muted" style="padding:30px 0">Keine Daten in diesem Zeitraum.</div>';
    else lineChart($('#ch'), { labels, series: S, unit: isH ? 'kW' : 'kWh' });
    $('#lg').innerHTML = legend(S);
    const t = r.totals, c = t.cost;
    $('#sums').innerHTML = [['Erzeugung', t.pv, 'kWh'], ['Verbrauch', t.house, 'kWh'], ['Netzbezug', t.import, 'kWh'], ['Einspeisung', t.export, 'kWh']].map(([k, v, u]) => `<div class="card"><div class="k">${k}</div><div class="v">${num(v)} <small>${u}</small></div></div>`).join('')
      + (c ? [['Netzkosten', c.gridCost], ['Einspeisevergütung', c.feedRevenue], ['Ersparnis durch Eigenverbrauch', c.saving]].map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${eur(v)}</div></div>`).join('') : '');
    if (t.unpricedHours) $('#msg').innerHTML = `<div class="warn">Für ${t.unpricedHours} Stunden gibt es keinen gültigen Preis, deshalb fehlen dort die Kosten. Preise unter „Preise“ eintragen.</div>`;
  } catch (e) { $('#ch').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
function flow({ pv, house, bat, net, soc }) {
  const on = v => v != null && Math.abs(v) > 0.02;
  const p = (d, c, act, rev, dur) => `<path d="${d}" stroke="${c}" ${act ? `stroke-dasharray="2 9"><animate attributeName="stroke-dashoffset" to="${rev ? 110 : -110}" dur="${dur}s" repeatCount="indefinite"/>` : 'opacity=".25">'}</path>`;
  const node = (cx, cy, c, name, val) => `<circle cx="${cx}" cy="${cy}" r="38" fill="#10172b" stroke="${c}" stroke-width="2"/><text x="${cx}" y="${cy - 2}" fill="#e8ecf8" font-size="15" text-anchor="middle">${name}</text><text x="${cx}" y="${cy + 14}" fill="${c}" font-size="14" text-anchor="middle">${val}</text>`;
  const k = v => v == null ? '–' : num(Math.abs(v), 2) + ' kW';
  return `<svg viewBox="0 0 480 250"><g fill="none" stroke-width="3" stroke-linecap="round">
    ${p('M240 83V125', '#fbbf24', on(pv), false, 2)}${p('M240 125H80V167', '#60a5fa', on(house), false, 2.5)}
    ${p('M240 125V167', '#34d399', on(bat), bat < 0, 3)}${p('M240 125H400V167', net > 0 ? '#f87171' : '#a78bfa', on(net), net < 0, 3)}</g>
    ${node(240, 45, '#fbbf24', 'PV', k(pv))}${node(80, 205, '#60a5fa', 'Haus', k(house))}${node(240, 205, '#34d399', soc == null ? 'Akku' : 'Akku ' + num(soc, 0) + ' %', k(bat))}${node(400, 205, net > 0 ? '#f87171' : '#a78bfa', 'Netz', k(net))}</svg>`;
}

async function viewConsumers() {
  main.innerHTML = `<div id="pk"></div><div class="card"><div class="k" id="ttl"></div><div id="ch"></div><div id="lg"></div></div><div class="card tbl" id="tb"></div><div id="msg"></div>`;
  $('#pk').replaceWith(picker(() => viewConsumers()));
  try {
    const r = await api(`/range?range=${state.range}&date=${state.date}`);
    $('#ttl').textContent = title(r);
    const cs = [...r.consumers.map(c => ({ id: c.id, name: c.name, color: c.color })), { id: 'rest', name: 'Rest vom Haus', color: '#8b95b3' }];
    const val = (b, id) => id === 'rest' ? b.rest : b.cons[id], isH = r.gran === 'hour';
    const S = cs.map(c => ({ name: c.name, color: c.color, values: r.buckets.map(b => val(b, c.id)) }));
    if (r.buckets.length) lineChart($('#ch'), { labels: r.buckets.map(b => label(b, r.gran)), series: S, unit: isH ? 'kW' : 'kWh' }); else $('#ch').innerHTML = '<div class="muted" style="padding:30px 0">Keine Daten in diesem Zeitraum.</div>';
    $('#lg').innerHTML = legend(S);
    const t = r.totals, tc = t.cost?.cons || {};
    $('#tb').innerHTML = `<table><tr><th>Verbraucher</th><th class="n">kWh</th><th class="n">Anteil</th><th class="n">Netzkosten</th></tr>${cs.map(c => { const k = c.id === 'rest' ? t.rest : t.cons[c.id]; return `<tr><td><span class="dot" style="background:${c.color}"></span>${esc(c.name)}</td><td class="n">${num(k)}</td><td class="n">${t.house ? num((k ?? 0) / t.house * 100, 0) + ' %' : '–'}</td><td class="n">${eur(tc[c.id])}</td></tr>`; }).join('')}
      <tr><td><b>Haus gesamt</b></td><td class="n"><b>${num(t.house)}</b></td><td></td><td class="n"><b>${eur(t.cost?.gridCost)}</b></td></tr></table>`;
    let m = '<div class="muted">Netzkosten je Verbraucher: Der Netzanteil jeder Stunde (Bezug geteilt durch Hausverbrauch) wird anteilig verteilt, bewertet mit dem damals gültigen Preis. Grundpreis ist nicht enthalten.</div>';
    if (t.unpricedHours) m += `<div class="warn">Für ${t.unpricedHours} Stunden fehlt ein gültiger Preis, dort sind keine Kosten berechnet.</div>`;
    if (t.restNegativeHours) m += `<div class="warn">In ${t.restNegativeHours} Stunden sind die Verbraucher zusammen größer als der Hausverbrauch (Messungenauigkeit). „Rest“ wurde dort auf 0 gesetzt.</div>`;
    $('#msg').innerHTML = m;
  } catch (e) { $('#tb').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

async function viewAdmin() {
  if (!me.admin) return viewLogin();
  const [prices, cons] = await Promise.all([api('/prices'), api('/consumers')]);
  main.innerHTML = `<div class="card tbl"><div class="k">Preis-Zeiträume</div><p class="muted">Jede Stunde wird mit dem Preis gerechnet, der an diesem Tag gültig war. Eintrag mit „gültig ab“, bis ein neuerer beginnt.</p>
    <table id="pt"><tr><th>Gültig ab</th><th>Bezug ct/kWh</th><th>Grundpreis €/Monat</th><th>Einspeisung ct/kWh</th><th></th></tr></table>
    <p class="row"><button class="btn g" id="addP">+ Zeitraum</button><button class="btn" id="saveP">Speichern</button><span id="mP" class="muted"></span></p></div>
    <div class="card tbl"><div class="k">Verbraucher</div><p class="muted">Messreihen in der InfluxDB. „Rest vom Haus“ wird automatisch berechnet. Leistung in Watt.</p>
    <table id="ct"><tr><th>Name</th><th>Measurement</th><th>Feld</th><th>Farbe</th><th></th></tr></table>
    <p class="row"><button class="btn g" id="addC">+ Verbraucher</button><button class="btn" id="saveC">Speichern</button><span id="mC" class="muted"></span></p></div>
    <div class="card"><div class="k">Datenquelle prüfen</div><p class="muted">Zeigt, welche Measurements und Felder in der InfluxDB liegen. Damit stellen wir die Feldnamen richtig ein.</p><button class="btn g" id="chk">Prüfen</button><pre id="sch" class="muted" style="white-space:pre-wrap"></pre></div>
    <div class="card"><button class="btn g" id="out">Abmelden</button></div>`;
  const pr = (p = {}) => `<tr><td><input type="date" value="${esc(p.valid_from || '')}"></td><td><input inputmode="decimal" value="${p.buy_ct ?? ''}"></td><td><input inputmode="decimal" value="${p.base_eur_month ?? ''}"></td><td><input inputmode="decimal" value="${p.feed_ct ?? ''}"></td><td><button class="btn g">✕</button></td></tr>`;
  const cr = (c = {}) => `<tr data-id="${c.id || ''}"><td><input value="${esc(c.name || '')}"></td><td><input value="${esc(c.measurement || '')}"></td><td><input value="${esc(c.field || '')}"></td><td><input type="color" value="${esc(c.color || '#f59e0b')}"></td><td><button class="btn g">✕</button></td></tr>`;
  $('#pt').insertAdjacentHTML('beforeend', prices.map(pr).join('')); $('#ct').insertAdjacentHTML('beforeend', cons.map(cr).join(''));
  main.onclick = async e => {
    const id = e.target.id, b = e.target.closest('button'); if (!b) return;
    if (b.textContent === '✕') return b.closest('tr').remove();
    if (id === 'addP') $('#pt').insertAdjacentHTML('beforeend', pr({ valid_from: new Date().toLocaleDateString('sv-SE') }));
    if (id === 'addC') $('#ct').insertAdjacentHTML('beforeend', cr({ measurement: cons[0]?.measurement || 'SENEC' }));
    const rows = t => [...t.querySelectorAll('tr')].slice(1).map(r => [...r.querySelectorAll('input')].map(i => i.value));
    const dec = s => Number(String(s).replace(',', '.'));
    if (id === 'saveP') try { await api('/prices', { method: 'PUT', body: rows($('#pt')).map(([a, b, c, d]) => ({ valid_from: a, buy_ct: dec(b), base_eur_month: dec(c), feed_ct: dec(d) })) }); $('#mP').textContent = 'Gespeichert'; } catch (x) { $('#mP').textContent = x.message; }
    if (id === 'saveC') try { const trs = [...$('#ct').querySelectorAll('tr')].slice(1); await api('/consumers', { method: 'PUT', body: trs.map(tr => { const [n, m, f, c] = [...tr.querySelectorAll('input')].map(i => i.value); return { id: tr.dataset.id ? +tr.dataset.id : undefined, name: n, measurement: m, field: f, color: c }; }) }); $('#mC').textContent = 'Gespeichert'; } catch (x) { $('#mC').textContent = x.message; }
    if (id === 'chk') { $('#sch').textContent = 'Prüfe …'; try { const s = await api('/schema'); $('#sch').textContent = 'Erwartet: ' + s.measurement + ' / ' + Object.values(s.fields).join(', ') + '\n\nGefunden:\n' + Object.entries(s.found).map(([m, f]) => m + ': ' + f.join(', ')).join('\n'); } catch (x) { $('#sch').textContent = x.message; } }
    if (id === 'out') { await api('/logout', { method: 'POST' }); me.admin = false; route(); }
  };
}
function viewLogin() {
  main.innerHTML = `<form class="login card"><div class="k">Anmelden</div><input type="password" name="password" placeholder="Passwort" autocomplete="current-password" autofocus><button class="btn">Anmelden</button><div id="e" class="err" style="display:none"></div>${me.configured === false ? '<div class="warn">Auf dem Server ist kein ADMIN_PASSWORD gesetzt.</div>' : ''}</form>`;
  main.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    try { await api('/login', { method: 'POST', body: { password: e.target.password.value } }); me = await api('/me'); route(); } catch (x) { const el = $('#e'); el.style.display = 'block'; el.textContent = x.message; }
  };
}

// ---------- Routing ----------
const views = { '': viewHome, verbraucher: viewConsumers, preise: viewAdmin };
async function route() {
  clearTimers(); main.onclick = null; tip.style.display = 'none';
  const h = location.hash.slice(1);
  $('#nav').innerHTML = [['', 'Übersicht'], ['verbraucher', 'Verbraucher'], ['preise', 'Einstellungen']].map(([k, v]) => `<a href="#${k}" class="${h === k ? 'on' : ''}">${v}</a>`).join('');
  if (!me.admin && me.loginRequired && h !== 'preise') return viewLogin();
  (views[h] || viewHome)();
}
addEventListener('hashchange', route);
me = await fetch('/api/me').then(r => r.json()).catch(() => ({ admin: false, loginRequired: true }));
route();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
