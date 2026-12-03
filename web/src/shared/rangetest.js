// Range test maths: LoRa sensitivity, distance, and a free-space projection
// of how far the link would reach from what was measured so far.

// SX126x demodulator SNR limit per spreading factor (dB), from the datasheet.
const SNR_LIMIT = { 5: -2.5, 6: -5, 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 };

// Receiver sensitivity: thermal noise + bandwidth + noise figure + SNR limit.
export function loraSensitivityDbm(sf, bwKHz, noiseFigureDb = 6) {
  return -174 + 10 * Math.log10(bwKHz * 1000) + noiseFigureDb + (SNR_LIMIT[sf] ?? -10);
}

export function distanceM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Free space loses 6 dB per doubling of distance (20 dB per decade). From a
// measurement at distM with rssiDbm, the distance where the signal would sit
// marginDb above sensitivity.
export function projectRangeM(distM, rssiDbm, sensDbm, marginDb = 10) {
  if (!(distM > 0) || rssiDbm == null) return null;
  return distM * 10 ** ((rssiDbm - sensDbm - marginDb) / 20);
}

// Best projection over the samples: the median of the per-sample projections
// from the farther half of the test (close-in readings over-estimate).
export function summarize(samples, sensDbm, marginDb = 10) {
  const heard = samples.filter((s) => s.heard && s.dist != null);
  const maxDist = heard.reduce((m, s) => Math.max(m, s.dist), 0);
  const far = heard.filter((s) => s.dist >= maxDist / 2 && s.rssi != null);
  const proj = far.map((s) => projectRangeM(s.dist, s.rssi, sensDbm, marginDb)).filter((x) => x).sort((a, b) => a - b);
  return {
    samples: samples.length,
    heard: heard.length,
    maxDistM: maxDist,
    // Close-in readings say little about the far end: project from 50 m on.
    projectedM: proj.length && maxDist >= 50 ? proj[Math.floor(proj.length / 2)] : null,
    lossPct: samples.length ? Math.round((1 - heard.length / samples.length) * 100) : null,
  };
}

export function toCSV(samples) {
  const cols = ['time', 'link', 'dist_m', 'rssi_dbm', 'snr_db', 'rate_hz', 'loss_pct', 'heard', 'rocket_lat', 'rocket_lon', 'ground_lat', 'ground_lon', 'alt_m'];
  return [cols.join(','), ...samples.map((s) => [new Date(s.at).toISOString(), s.link, s.dist?.toFixed(1) ?? '', s.rssi ?? '', s.snr ?? '', s.rate?.toFixed(1) ?? '', s.loss ?? '', s.heard ? 1 : 0,
    s.lat?.toFixed(7) ?? '', s.lon?.toFixed(7) ?? '', s.gLat?.toFixed(7) ?? '', s.gLon?.toFixed(7) ?? '', s.alt?.toFixed(1) ?? ''].join(','))].join('\n');
}
