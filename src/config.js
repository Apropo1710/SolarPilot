// Konfiguration nur aus Umgebungsvariablen. Nie Tokens ins Repo.
const env = process.env;
// Messreihen als "Measurement.Feld", wie sie in der InfluxDB liegen (per Datenquelle prüfen kontrolliert).
const DEFAULT_SERIES = {
  pv: 'inverter.power',
  house: 'house.power',
  import: 'grid.import_power',
  export: 'grid.export_power',
  charge: 'battery.charging_power',
  discharge: 'battery.discharging_power',
  soc: 'battery.soc',
};
const split = v => { const i = v.indexOf('.'); return { m: v.slice(0, i), f: v.slice(i + 1) }; };
export function loadConfig(e = env) {
  return {
    port: Number(e.PORT || 8080),
    dataDir: e.DATA_DIR || './data',
    tz: e.TZ || 'Europe/Berlin',
    influx: {
      url: (e.INFLUX_URL || 'http://192.168.178.27:8086').replace(/\/$/, ''),
      token: e.INFLUX_TOKEN || '',
      org: e.INFLUX_ORG || 'solectrus',
      bucket: e.INFLUX_BUCKET || 'solectrus',
      series: Object.fromEntries(Object.entries({ ...DEFAULT_SERIES, ...(e.INFLUX_SERIES ? JSON.parse(e.INFLUX_SERIES) : {}) }).map(([k, v]) => [k, split(v)])),
    },
    adminPassword: e.ADMIN_PASSWORD || '',
    publicView: e.PUBLIC_VIEW !== '0',
    sessionSecret: e.SESSION_SECRET || '',
    secureCookie: e.SECURE_COOKIE === '1',
  };
}
