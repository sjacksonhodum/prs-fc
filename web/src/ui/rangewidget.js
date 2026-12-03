// Ground station "Range test" widget: walk or drive the rocket away and log
// signal against distance, once a second, with a projected maximum range.
import { h, text, fill, download } from './dom.js';
import { button, metric, segmented } from './components.js';
import { toast } from './toast.js';
import { LineChart } from './chart.js';
import { loraSensitivityDbm, distanceM, summarize, toCSV } from '../shared/rangetest.js';

const km = (m) => (m == null ? '—' : m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

function radioSettings() {
  try { return { sf: 8, bwKHz: 500, ...JSON.parse(localStorage.getItem('prs.loraRadio') || '{}') }; } catch { return { sf: 8, bwKHz: 500 }; }
}

export function rangeWidget(el, api) {
  const { gs } = api;
  const samples = [];
  let timer = null, watch = null, ground = null, groundSrc = 'pad';
  const m = { dist: metric('Distance'), rssi: metric('RSSI', { unit: 'dBm' }), snr: metric('SNR', { unit: 'dB' }), rate: metric('Packets', { unit: '/s' }), max: metric('Farthest heard'), proj: metric('Projected range') };
  const note = h('div', { class: 'tiny muted' });
  const chartEl = h('div', { style: { flex: 1, minHeight: '90px' } });
  const chart = new LineChart(chartEl, { series: [{ label: 'RSSI', slot: 2 }], unit: 'dBm', windowMs: 600000, height: 110, decimals: 0, capacity: 4000 });
  api.onDestroy(() => { chart.destroy(); stop(); });

  const startBtn = button('Start', { small: true, variant: 'primary', icon: 'play', onClick: () => (timer ? stop() : start()) });
  const src = segmented({ value: groundSrc, small: true, options: [['pad', 'Pad position'], ['me', 'My location']], onChange: (v) => { groundSrc = v; v === 'me' ? locate() : stopLocate(); } });
  el.append(
    h('div', { class: 'row-between', style: { marginBottom: '8px', gap: '6px', flexWrap: 'wrap' } },
      h('div', { class: 'row', style: { gap: '6px' } }, startBtn, src),
      h('div', { class: 'row', style: { gap: '4px' } },
        button('CSV', { small: true, variant: 'ghost', icon: 'download', onClick: () => (samples.length ? download(`range-test-${new Date().toISOString().slice(0, 16)}.csv`, toCSV(samples), 'text/csv') : toast('Nothing recorded yet', 'error')) }),
        button('Clear', { small: true, variant: 'ghost', onClick: () => { samples.length = 0; chart.clear(); paint(); } }))),
    h('div', { class: 'metrics metrics-compact' }, Object.values(m)),
    chartEl, note);

  function locate() {
    if (!navigator.geolocation) { toast('This browser has no location access', 'error'); return; }
    watch = navigator.geolocation.watchPosition((p) => { ground = { lat: p.coords.latitude, lon: p.coords.longitude }; },
      (e) => toast(`Location: ${e.message}`, 'error'), { enableHighAccuracy: true });
  }
  function stopLocate() { if (watch != null) navigator.geolocation.clearWatch(watch); watch = null; }

  function link() {
    if (gs.links.lora.mode) return 'lora';
    if (gs.links.mavlink.mode) return 'mavlink';
    return null;
  }

  function sample() {
    const k = link();
    if (!k) return;
    const L = gs.links[k];
    const s = gs.state;
    const g = groundSrc === 'me' ? ground : gs.home;
    const fresh = L.lastAt && performance.now() - L.lastAt < 1500;
    const pos = s.lat || s.lon ? { lat: s.lat, lon: s.lon } : null;
    const rec = {
      at: Date.now(), link: k, heard: !!fresh,
      rssi: k === 'lora' ? L.rssi : L.radio?.rssi ?? null, snr: k === 'lora' ? L.snr : null,
      rate: gs.rate(k), loss: L.stat?.loss ?? null, alt: s.alt,
      lat: pos?.lat, lon: pos?.lon, gLat: g?.lat, gLon: g?.lon,
      dist: pos && g ? distanceM(g.lat, g.lon, pos.lat, pos.lon) : null,
    };
    samples.push(rec);
    if (rec.heard && rec.rssi != null) chart.push(rec.at, [rec.rssi]);
    paint();
  }

  function paint() {
    const last = samples.at(-1);
    const rs = radioSettings();
    const sens = loraSensitivityDbm(rs.sf, rs.bwKHz);
    const sum = summarize(samples, sens);
    m.dist.set(km(last?.dist));
    m.rssi.set(last?.heard ? last.rssi ?? '—' : 'lost');
    m.snr.set(last?.snr ?? '—');
    m.rate.set(last ? last.rate.toFixed(1) : '—');
    m.max.set(km(sum.maxDistM));
    m.proj.set(link() === 'lora' ? (sum.projectedM ? km(sum.projectedM) : 'after 50 m') : '—');
    text(note, !link() ? 'Connect the LoRa ground radio or a MAVLink radio first.'
      : !timer && !samples.length ? 'Start, then carry the rocket away (line of sight, antenna up). Samples once a second.'
        : `${sum.samples} samples, ${sum.lossPct ?? 0}% without a packet · ${link() === 'lora' ? `SF${rs.sf} / ${rs.bwKHz} kHz, sensitivity ${sens.toFixed(0)} dBm, projection keeps 10 dB margin (free space)` : 'MAVLink: RSSI as the radio reports it'}${groundSrc === 'pad' && !gs.home ? ' · no pad position yet' : ''}`);
  }

  function start() {
    if (!link()) { toast('Connect a ground radio first', 'error'); return; }
    timer = setInterval(sample, 1000);
    fill(startBtn.querySelector('span:last-child'), 'Stop');
    paint();
  }
  function stop() {
    clearInterval(timer);
    timer = null;
    stopLocate();
    if (startBtn.isConnected) fill(startBtn.querySelector('span:last-child'), 'Start');
  }
  paint();
}
