// Konfiguration nur aus Umgebungsvariablen. Nie Tokens ins Repo.
const env = process.env;
const DEFAULT_FIELDS = {
  pv: 'inverter_power',
  house: 'house_power',
  import: 'grid_import_power',
  export: 'grid_export_power',
  charge: 'battery_charging_power',
  discharge: 'battery_discharging_power',
  soc: 'battery_soc',
};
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
      measurement: e.INFLUX_MEASUREMENT || 'SENEC',
      fields: { ...DEFAULT_FIELDS, ...(e.INFLUX_FIELDS ? JSON.parse(e.INFLUX_FIELDS) : {}) },
    },
    adminPassword: e.ADMIN_PASSWORD || '',
    publicView: e.PUBLIC_VIEW === '1',
    sessionSecret: e.SESSION_SECRET || '',
    secureCookie: e.SECURE_COOKIE === '1',
  };
}
