// Eigene Prognose, reine Rechenteile (ohne Ein-/Ausgabe, gut testbar):
// Sonnenstand, Einstrahlung auf die Dachflächen und das Lernen aus den eigenen Messwerten.
const RAD = Math.PI / 180;

// Sonnenstand (vereinfachte Formel, auf etwa 1 Grad genau, reicht hier völlig).
// Ergebnis in Grad: el = Höhe über dem Horizont, az = Richtung mit 0 = Süd, -90 = Ost, 90 = West (wie bei den Dachflächen).
export function sunPos(t, lat, lon) {
  const d = t / 864e5 - 10957.5; // Tage seit 1.1.2000 12:00 UTC
  const g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, e = (23.439 - 3.6e-7 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = 18.697374558 + 24.06570982441908 * d;
  const H = ((gmst * 15 + lon) * RAD - ra), phi = lat * RAD;
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  return { el: el / RAD, az: az / RAD };
}

// Ein Zeitabschnitt [t, t+dur) mit Wetter (W/m², Mittel des Abschnitts) → Merkmale für das Modell:
// D = direkte Sonne auf allen Dachflächen, F = Streulicht auf allen Dachflächen, beides in kW (kWp × Einstrahlung / 1000).
// Dazu der Sonnenstand in der Mitte des Abschnitts (für den Schatten).
export function features(t, dur, w, site) {
  const n = Math.max(1, Math.round(dur / 3e5)), pos = []; // alle 5 Minuten ein Sonnenstand
  for (let i = 0; i < n; i++) pos.push(sunPos(t + (i + 0.5) * dur / n, site.lat, site.lon));
  const mid = sunPos(t + dur / 2, site.lat, site.lon);
  let D = 0, F = 0;
  const dni = Math.max(0, w.dni || 0), dhi = Math.max(0, w.dhi || 0), ghi = Math.max(0, w.ghi || 0);
  for (const p of site.planes) {
    const b = p.dec * RAD, cb = Math.cos(b), sb = Math.sin(b);
    let c = 0;
    for (const s of pos) if (s.el > 0) c += Math.max(0, Math.sin(s.el * RAD) * cb + Math.cos(s.el * RAD) * sb * Math.cos((s.az - p.az) * RAD));
    D += p.kwp * dni * c / pos.length / 1000;
    F += p.kwp * (dhi * (1 + cb) / 2 + ghi * 0.2 * (1 - cb) / 2) / 1000; // Streulicht gleichmäßig + etwas Bodenreflexion
  }
  return { D, F, el: mid.el, az: mid.az, bin: binOf(mid.el, mid.az), cls: clsOf(t + dur / 2, mid.el, ghi) };
}

// Streulicht-Klasse = Jahreszeit (0 Winter Nov–Feb, 1 Übergang, 2 Sommer Mai–Aug) × Wolkendicke (5 Stufen nach dem
// Verhältnis vorhergesagte Einstrahlung zu wolkenlosem Himmel). Bei sehr tiefer Sonne zählt die mittlere Stufe.
const SEASON = [0, 0, 1, 1, 2, 2, 2, 2, 1, 1, 0, 0];
export function clsOf(t, el, ghi) {
  const se = Math.sin(el * RAD), season = SEASON[new Date(t).getUTCMonth()];
  if (se < 0.05) return season * 5 + 2;
  const clear = 1098 * se * Math.exp(-0.057 / se); // wolkenloser Himmel (einfache Formel)
  return season * 5 + Math.max(0, Math.min(4, Math.floor(ghi / clear * 5)));
}

// Schatten-Raster: Sonnenrichtung in 10-Grad-, Sonnenhöhe in 5-Grad-Schritten.
export const binOf = (el, az) => Math.max(0, Math.min(17, Math.floor(el / 5))) * 36 + Math.max(0, Math.min(35, Math.floor((az + 180) / 10)));
export const SNOW_M = 0.02; // ab 2 cm Schnee am Boden gilt eine Stunde als „Schnee“

// Vorhersage in kW für einen Abschnitt. Ohne gelerntes Modell: übliche Verluste (Faktor 0,8).
export function predict(m, f, snow = 0, month = 0) {
  const a = m ? (m.bins[f.bin] ?? m.a) : 0.8, b = m ? (m.bc?.[f.cls] ?? m.b) : 0.8;
  let p = (a * f.D + b * f.F) * (m?.months?.[month] ?? 1);
  if (m && snow >= SNOW_M && m.snow != null) p *= m.snow;
  return Math.max(0, m?.pmax ? Math.min(p, m.pmax) : p);
}

// Lernen. rows: Float64Array mit je S Werten pro Stunde [t, D, F, Sonnenstand-Feld, Schnee in m, gemessene Erzeugung in kW, Streulicht-Klasse].
// 1. Grundwerte a (Sonne direkt) und b (Streulicht) über alle schneefreien Stunden (kleinste Quadrate).
// 2. Je Sonnenstand ein eigenes a (erkennt Schatten) und je Jahreszeit/Wolkendicke ein eigenes b (trübe Wintertage),
//    abwechselnd zweimal, jeweils zum Grundwert hingezogen, wenn es wenig Daten gibt.
// 3. Monats-Ausgleich, Schnee-Faktor und Obergrenze (Wechselrichter, Einspeisegrenze) aus den Messwerten.
// 4. Rückblick: mittlere Abweichung der Tagessummen in Prozent.
export const S = 7;
export function fit(rows, { dayOf } = {}) {
  const N = rows.length / S;
  let dd = 0, df = 0, ff = 0, dp = 0, fp = 0, n = 0;
  const peaks = [];
  for (let i = 0; i < N; i++) {
    const o = i * S, D = rows[o + 1], F = rows[o + 2], s = rows[o + 4], P = rows[o + 5];
    if (P > 0) peaks.push(P);
    if (s >= SNOW_M || D + F < 0.01) continue;
    dd += D * D; df += D * F; ff += F * F; dp += D * P; fp += F * P; n++;
  }
  if (n < 24 * 20 || dd <= 0 || ff <= 0) return null; // zu wenig Daten (weniger als etwa 20 Tage)
  const det = dd * ff - df * df;
  let a = (dp * ff - fp * df) / det, b = (fp * dd - dp * df) / det;
  if (b < 0) { b = 0; a = dp / dd; } else if (a < 0) { a = 0; b = fp / ff; }
  peaks.sort((x, y) => x - y);
  const pmax = peaks.length ? peaks[Math.floor((peaks.length - 1) * 0.999)] * 1.05 : 0;
  peaks.length = 0;

  const m = { a, b, bins: {}, bc: {}, pmax, snow: null };
  // Ein Faktor je Gruppe (Sonnenstand-Feld bzw. Streulicht-Klasse), der Rest der Rechnung bleibt fest; Grundwert zählt wie 10 Stunden der Gruppe.
  const group = (slot, nG, feat, base, other) => {
    const sx = new Float64Array(nG), sy = new Float64Array(nG), sn = new Float64Array(nG), out = {};
    for (let i = 0; i < N; i++) {
      const o = i * S, x = rows[o + feat]; if (rows[o + 4] >= SNOW_M || x < 0.005) continue;
      const g = rows[o + slot]; sx[g] += x * x; sy[g] += x * (rows[o + 5] - other(o)); sn[g]++;
    }
    for (let g = 0; g < nG; g++) if (sx[g] > 0) { const k = 10 * sx[g] / sn[g]; out[g] = Math.round(Math.max(0, Math.min(2 * base, (sy[g] + k * base) / (sx[g] + k))) * 1e4) / 1e4; }
    return out;
  };
  for (let it = 0; it < 2; it++) {
    m.bins = group(3, 648, 1, a, o => (m.bc[rows[o + 6]] ?? b) * rows[o + 2]);
    m.bc = group(6, 15, 2, b, o => (m.bins[rows[o + 3]] ?? a) * rows[o + 1]);
  }
  const fOf = o => ({ D: rows[o + 1], F: rows[o + 2], bin: rows[o + 3], cls: rows[o + 6] });
  let sP = 0, sQ = 0;
  for (let i = 0; i < N; i++) { const o = i * S; if (rows[o + 4] < SNOW_M) continue; sQ += predict(m, fOf(o), 0); sP += rows[o + 5]; }
  if (sQ >= 5) m.snow = Math.round(Math.max(0, Math.min(1, sP / sQ)) * 1000) / 1000;

  if (dayOf) {
    // Jahreszeit-Ausgleich: je Kalendermonat, wie viel im Schnitt wirklich kam, zum Wert 1 hingezogen (zählt wie 10 kWh).
    const mp = new Float64Array(13), mq = new Float64Array(13);
    for (let i = 0; i < N; i++) {
      const o = i * S; if (rows[o + 4] >= SNOW_M) continue;
      const mo = Number(dayOf(rows[o]).slice(5, 7));
      mq[mo] += predict(m, fOf(o), 0); mp[mo] += rows[o + 5];
    }
    m.months = {}; m.mbias = {};
    for (let mo = 1; mo <= 12; mo++) if (mq[mo] > 0) {
      m.months[mo] = Math.round(Math.max(0.3, Math.min(1.5, (mp[mo] + 10) / (mq[mo] + 10))) * 1000) / 1000;
      m.mbias[mo] = Math.round((mq[mo] / Math.max(mp[mo], 1e-9) - 1) * 1000) / 10; // ohne Ausgleich: so viel % zu hoch (+) bzw. zu niedrig (−)
    }
    // Rückblick über die Lerndaten: Tagessummen gemessen gegen berechnet.
    const day = new Map();
    for (let i = 0; i < N; i++) {
      const o = i * S, d = dayOf(rows[o]);
      const q = predict(m, fOf(o), rows[o + 4], Number(d.slice(5, 7)));
      const x = day.get(d) || [0, 0, 0]; x[0] += q; x[1] += rows[o + 5]; x[2]++; day.set(d, x);
    }
    let err = 0, act = 0, days = 0;
    for (const [, x] of day) if (x[2] >= 20) { err += Math.abs(x[0] - x[1]); act += x[1]; days++; }
    m.days = days; m.err = act > 0 ? Math.round(err / act * 1000) / 10 : null;
  }
  m.a = Math.round(a * 1e4) / 1e4; m.b = Math.round(b * 1e4) / 1e4; m.pmax = Math.round(pmax * 1000) / 1000;
  return m;
}
