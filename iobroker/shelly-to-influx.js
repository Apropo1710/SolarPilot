/*
 * Shelly-Steckdosen → SolarPilot (ioBroker JavaScript-Adapter)
 *
 * Schreibt die aktuelle Leistung (Watt) ALLER Shelly-Steckdosen mit Leistungsmessung
 * (Datenpunkte shelly.0.*.Relay*.Power) in die InfluxDB, jede Steckdose als eigene Messreihe:
 *
 *     Measurement  shelly_<Geräte-ID>      (stabil, ändert sich nie)
 *     Feld power   Leistung in Watt
 *     Feld name    Anzeigename aus ioBroker (nur zur Anzeige in SolarPilot)
 *
 * - Neue Steckdosen werden beim nächsten Durchlauf automatisch erkannt.
 * - Alle Steckdosen gehen gebündelt in EINEM Schreibvorgang pro Durchlauf raus.
 * - Ist eine Steckdose offline (Datenpunkt ".online" = false), wird für sie nichts geschrieben.
 *   Dann fehlt der Wert in SolarPilot, statt einen alten Wert zu wiederholen.
 * - Es wird nur gelesen (ioBroker) und in die InfluxDB geschrieben. Die Steckdosen selbst
 *   werden nicht abgefragt.
 *
 * Einrichtung: token unten eintragen, Skript im JavaScript-Adapter anlegen und starten.
 */

const INFLUX = {
    host: '192.168.178.27',
    port: 8086,
    org: 'solectrus',
    bucket: 'solectrus',
    token: 'xxx',
};

const INTERVAL_MINUTES = 1;   // bei hoher Last auf 2 oder 5 erhöhen (ab 5 werden kurze Druckjobs ungenau)
const MIN_WATT = 0;           // Werte unter diesem Wert werden als 0 geschrieben (Rauschen unterdrücken), z. B. 1

const http = require('node:http');

const measurementFor = id => 'shelly_' + id.replace(/^shelly\.\d+\./, '').replace(/\.Power$/, '').replace(/[^A-Za-z0-9_-]+/g, '_');

function displayName(id) {
    const parts = id.split('.');                       // shelly . 0 . <Gerät> . Relay0 . Power
    const device = parts.slice(0, 3).join('.');
    const relay = parts[3];
    const obj = getObject(device);
    let name = obj && obj.common && obj.common.name;
    if (name && typeof name === 'object') name = name.de || name.en || Object.values(name)[0];
    name = String(name || parts[2]);
    const relays = $(`state[id=${device}.Relay*.Power]`).length;
    return relays > 1 ? `${name} ${relay}` : name;
}

function escapeString(s) { return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"'); }

function writeLines(lines) {
    return new Promise((resolve, reject) => {
        const body = lines.join('\n');
        const req = http.request({
            host: INFLUX.host, port: INFLUX.port, method: 'POST',
            path: `/api/v2/write?org=${encodeURIComponent(INFLUX.org)}&bucket=${encodeURIComponent(INFLUX.bucket)}&precision=s`,
            headers: { Authorization: `Token ${INFLUX.token}`, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) },
            timeout: 15000,
        }, res => {
            let text = '';
            res.on('data', c => { text += c; });
            res.on('end', () => res.statusCode === 204 ? resolve() : reject(new Error(`InfluxDB ${res.statusCode}: ${text}`)));
        });
        req.on('timeout', () => req.destroy(new Error('InfluxDB: Zeitüberschreitung')));
        req.on('error', reject);
        req.end(body);
    });
}

let lastCount = -1;
async function run() {
    const ts = Math.floor(Date.now() / 1000);
    const ids = [];
    $('state[id=shelly.0.*.Relay*.Power]').each(id => { ids.push(id); });
    const lines = [], skipped = [];
    for (const id of ids) {
        const st = getState(id);
        if (!st || typeof st.val !== 'number' || !isFinite(st.val)) { skipped.push(`${displayName(id)} (${id}): kein Zahlenwert`); continue; }
        const online = getState(id.split('.').slice(0, 3).join('.') + '.online');
        if (online && online.val === false) { skipped.push(`${displayName(id)} (${id}): offline`); continue; }
        const watt = st.val < MIN_WATT ? 0 : Math.round(st.val * 10) / 10;
        lines.push(`${measurementFor(id)} power=${watt},name="${escapeString(displayName(id))}" ${ts}`);
    }
    if (lines.length !== lastCount) {
        log(`Shelly→SolarPilot: ${lines.length} von ${ids.length} Steckdosen werden geschrieben`, 'info');
        skipped.forEach(t => log(`Shelly→SolarPilot: übersprungen: ${t}`, 'info'));
        lastCount = lines.length;
    }
    if (lines.length) await writeLines(lines);
}
const safeRun = () => run().catch(e => log(`Shelly→SolarPilot: ${e.message}`, 'warn'));

safeRun();
schedule(`*/${INTERVAL_MINUTES} * * * *`, safeRun);
