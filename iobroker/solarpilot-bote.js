/*
 * SolarPilot-Bote (ioBroker, JavaScript-Adapter) – Version 1
 *
 * Verbindet ioBroker mit SolarPilot. Am einfachsten in SolarPilot unter Einstellungen → ioBroker-Anbindung
 * herunterladen: Dann sind Adresse und Schlüssel unten schon eingetragen.
 *
 * Was das Skript macht:
 * - meldet sich alle 10 Sekunden kurz bei SolarPilot und holt die Liste der Datenpunkte, die dort als Verbraucher
 *   ausgewählt sind, und den InfluxDB-Zugang (so muss hier kein Token stehen),
 * - schreibt jede Minute die aktuellen Werte dieser Datenpunkte (Watt) in die InfluxDB,
 * - sucht auf Wunsch von SolarPilot nach messenden Geräten (Leistungs-Datenpunkte in Watt) und schickt die Liste,
 * - schickt auf Wunsch den Objektbaum (alle Zahlen-Datenpunkte mit Name und Einheit) zum Auswählen in SolarPilot.
 * Es liest in ioBroker nur, es schaltet nichts und ändert nichts.
 *
 * Ersetzt das alte Skript "Shelly-Steckdosen → SolarPilot": das alte Skript bitte stoppen.
 */

const SOLARPILOT = '__SOLARPILOT__';   // Adresse von SolarPilot, z. B. 'http://192.168.178.27:8090'
const KEY = '__KEY__';                 // Schlüssel aus SolarPilot (Einstellungen → ioBroker-Anbindung)
const INFLUX_TOKEN = '';               // leer lassen = Token aus SolarPilot. Nur eintragen, wenn dieser nicht schreiben darf.

const VERSION = 1;
const POLL_SECONDS = 10;
const http = require('node:http'), https = require('node:https'), { URL } = require('node:url'); // URL gibt es im ioBroker-Skript nicht von selbst

let conf = null, busy = false, stats = { at: null, written: 0, total: 0, skipped: [], error: null }, lastLog = '';
const say = (text, level = 'info') => { if (text !== lastLog) { log('SolarPilot: ' + text, level); lastLog = text; } };

function request(url, method, headers, body) {
    return new Promise((resolve, reject) => {
        const u = new URL(url), lib = u.protocol === 'https:' ? https : http;
        const req = lib.request(u, { method, headers: { ...headers, 'Content-Length': Buffer.byteLength(body || '') }, timeout: 15000 }, res => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', c => { if (text.length < 1e6) text += c; });
            res.on('end', () => resolve({ status: res.statusCode, text }));
        });
        req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
        req.on('error', reject);
        req.end(body || '');
    });
}
async function toSolarPilot(path, data) {
    const r = await request(SOLARPILOT + path, 'POST', { 'Content-Type': 'application/json', 'X-SolarPilot-Key': KEY }, JSON.stringify(data));
    let j = {}; try { j = JSON.parse(r.text); } catch (e) { /* keine JSON-Antwort */ }
    if (r.status !== 200) throw new Error(`${SOLARPILOT} antwortet ${r.status}${j.error ? ': ' + j.error : ''}`);
    return j;
}

// ---------- Hilfen für ioBroker-Objekte ----------
const hasObject = id => typeof existsObject === 'function' ? existsObject(id) : true;
const objOf = id => hasObject(id) ? getObject(id) : null;
function nameOf(obj) {
    let n = obj && obj.common && obj.common.name;
    if (n && typeof n === 'object') n = n.de || n.en || Object.values(n)[0];
    return n ? String(n) : '';
}
const parentId = id => id.slice(0, id.lastIndexOf('.'));
// Nächstes Gerät (bzw. Kanal) oberhalb des Datenpunkts, für einen verständlichen Namen.
function deviceOf(id) {
    let p = id, channel = null;
    for (let i = 0; i < 4 && p.split('.').length > 3; i++) {
        p = parentId(p);
        const o = objOf(p);
        if (!o) continue;
        if (o.type === 'device') return { id: p, name: nameOf(o) || p.split('.').pop() };
        if (o.type === 'channel' && !channel) channel = { id: p, name: nameOf(o) || p.split('.').pop() };
    }
    return channel || { id: parentId(id), name: parentId(id).split('.').pop() };
}
// Offline-Erkennung über die üblichen Merker der Adapter (online/available/alive/reachable = false, UNREACH = true).
const FLAGS = [['online', false], ['available', false], ['alive', false], ['reachable', false], ['UNREACH', true], ['unreach', true], ['0.UNREACH', true]];
function isOffline(id) {
    const parts = id.split('.');
    for (let n = parts.length - 1; n >= 3; n--) {
        const base = parts.slice(0, n).join('.');
        for (const [f, bad] of FLAGS) {
            const sid = base + '.' + f;
            if (sid !== id && existsState(sid)) { const s = getState(sid); if (s && s.val === bad) return true; }
        }
    }
    return false;
}
const factorOf = unit => ({ W: 1, kW: 1000 })[String(unit || '').trim()] || 0;

// ---------- Geräte erkennen ----------
// Sicher: ioBroker kennzeichnet den Datenpunkt selbst als Leistung (Rolle value.power oder value.power.active) und die Einheit ist W/kW.
// Unsicher (nur zur Auswahl, nie automatisch): Einheit W/kW, Zahl, Name klingt nach Leistung, aber ohne passende Rolle.
const SKIP = /^(alias|0_userdata|javascript|system|admin|influxdb|history|sql|backitup)\./;
const NOT_POWER = /factor|limit|max|min|set|soll|threshold|schwelle|reactive|blind|apparent|schein|forecast|prognose|avg|average|mittel|today|heute|total|gesamt/i;
function scan() {
    const list = [];
    $('state[unit]').each(id => {
        if (SKIP.test(id) || list.length >= 500) return;
        const o = objOf(id), c = o && o.common;
        if (!c || !factorOf(c.unit) || (c.type && c.type !== 'number') || c.read === false) return;
        const role = String(c.role || ''), last = id.split('.').pop();
        const sure = role === 'value.power' || role === 'value.power.active';
        const maybe = !sure && !/^level/.test(role) && !/consumption|produced/.test(role) && /power|leistung|watt/i.test(last) && !NOT_POWER.test(last);
        if (!sure && !maybe) return;
        const st = getState(id), dev = deviceOf(id);
        list.push({ id, name: nameOf(o), device: dev.name, unit: String(c.unit).trim(), role, sure,
            val: st && typeof st.val === 'number' ? st.val * factorOf(c.unit) : null, offline: isOffline(id) });
    });
    return list;
}
async function sendCandidates() {
    const list = scan();
    await toSolarPilot('/api/bridge/candidates', { list });
    say(`${list.filter(x => x.sure).length} Leistungs-Datenpunkte erkannt (${list.filter(x => !x.sure).length} unsichere), an SolarPilot geschickt`);
}
// Objektbaum: alle Zahlen-Datenpunkte, in Paketen zu 1000.
async function sendTree() {
    const ids = [];
    $('state[type=number]').each(id => { if (!/^(system|admin)\./.test(id)) ids.push(id); });
    ids.sort();
    const devCache = new Map(), devName = id => { const p = parentId(id); if (!devCache.has(p)) devCache.set(p, deviceOf(id).name); return devCache.get(p); };
    const parts = Math.max(1, Math.ceil(ids.length / 1000));
    for (let p = 0; p < parts; p++) {
        const list = ids.slice(p * 1000, (p + 1) * 1000).map(id => { const o = objOf(id), c = (o && o.common) || {}; return { id, name: nameOf(o), dev: devName(id), unit: String(c.unit || '').trim(), role: String(c.role || '') }; });
        await toSolarPilot('/api/bridge/tree', { part: p, last: p === parts - 1, list });
    }
    say(`Objektbaum mit ${ids.length} Zahlen-Datenpunkten an SolarPilot geschickt`);
}

// ---------- Werte schreiben ----------
const escM = s => String(s).replace(/[,\s\\]/g, c => '\\' + c);
const escK = s => String(s).replace(/[,=\s\\]/g, c => '\\' + c);
async function writeValues() {
    if (!conf) return;
    const points = conf.points || [], lines = [], skipped = [], ts = Math.floor(Date.now() / 1000);
    for (const p of points) {
        if (!existsState(p.id)) { skipped.push(`${p.id}: Datenpunkt fehlt`); continue; }
        const st = getState(p.id), o = objOf(p.id), f = factorOf(o && o.common && o.common.unit) || 1;
        if (!st || typeof st.val !== 'number' || !isFinite(st.val)) { skipped.push(`${p.id}: kein Zahlenwert`); continue; }
        if (isOffline(p.id)) { skipped.push(`${p.id}: offline`); continue; }
        lines.push(`${escM(p.m)} ${escK(p.f)}=${Math.round(st.val * f * 10) / 10} ${ts}`);
    }
    stats = { at: Date.now(), written: lines.length, total: points.length, skipped, error: null };
    if (!lines.length) return;
    const ix = conf.influx || {}, token = INFLUX_TOKEN || ix.token;
    try {
        const r = await request(`${ix.url}/api/v2/write?org=${encodeURIComponent(ix.org)}&bucket=${encodeURIComponent(ix.bucket)}&precision=s`, 'POST',
            { Authorization: `Token ${token}`, 'Content-Type': 'text/plain; charset=utf-8' }, lines.join('\n'));
        if (r.status !== 204) throw new Error(`InfluxDB ${r.status}: ${r.text.slice(0, 200)}`);
        say(`schreibe ${lines.length} von ${points.length} Datenpunkten${skipped.length ? ' (übersprungen: ' + skipped.join('; ') + ')' : ''}`);
    } catch (e) { stats.error = 'InfluxDB: ' + e.message; say(stats.error, 'warn'); }
}

// ---------- Kontakt zu SolarPilot ----------
let first = true;
async function poll() {
    if (busy) return;
    busy = true;
    try {
        conf = await toSolarPilot('/api/bridge/poll', { version: VERSION, stats });
        if (conf.scan || first) await sendCandidates();
        if (conf.tree) await sendTree();
        first = false;
    } catch (e) { say(e.message + ' (letzte Auswahl wird weiter geschrieben)', 'warn'); }
    busy = false;
}

if (SOLARPILOT === '__SOLAR' + 'PILOT__' || KEY === '__K' + 'EY__') {
    log('SolarPilot: Adresse oder Schlüssel fehlt. Skript bitte in SolarPilot unter Einstellungen → ioBroker-Anbindung herunterladen.', 'error');
} else {
    poll();
    const timer = setInterval(poll, POLL_SECONDS * 1000);
    schedule('* * * * *', () => { writeValues().catch(e => say(e.message, 'warn')); });
    onStop(() => clearInterval(timer));
}
