import { h, text, fmt, download, pickFile, fill } from '../ui/dom.js';
import { panel, button, metric, emptyState } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { LineChart } from '../ui/chart.js';
import { createMap } from '../ui/map.js';
import { parseAnyLog as parseLog } from '../shared/prs3.js';

import { track } from '../core/stats.js';
import { createReplay } from '../ui/replay.js';

export const OPEN_LATEST = 'prs.openLatestLog';
import { PHASES, PHASE_LABEL } from '../shared/constants.js';

// Chart groups: one unit per chart (no dual axes).
const CHARTS = [
  { id: 'alt', label: 'Altitude', unit: 'm', fields: ['alt'], dec: 1 },
  { id: 'vs', label: 'Vertical speed', unit: 'm/s', fields: ['vspeed'], dec: 1 },
  { id: 'acc', label: 'Acceleration', unit: 'g', fields: ['acc_x', 'acc_y', 'acc_z'], dec: 2 },
  { id: 'gyro', label: 'Gyro', unit: '°/s', fields: ['gyro_x', 'gyro_y', 'gyro_z'], dec: 0 },
  { id: 'vbat', label: 'Battery', unit: 'V', fields: ['vbat'], dec: 2 },
  { id: 'current', label: 'Current', unit: 'A', fields: ['current'], dec: 2 },
  { id: 'pressure', label: 'Pressure', unit: 'Pa', fields: ['pressure'], dec: 0 },
  { id: 'link', label: 'Link quality', unit: '%', fields: ['lq'], dec: 0 },
  { id: 'rssi', label: 'RSSI', unit: 'dBm', fields: ['rssi'], dec: 0 },
  { id: 'sats', label: 'Satellites', unit: '', fields: ['sats'], dec: 0 },
  { id: 'temp', label: 'Temperatures', unit: '°C', fields: ['baro_temp', 'mcu_temp', 'imu_temp'], labels: ['Baro', 'MCU', 'IMU'], dec: 1 },
  { id: 'cpu', label: 'CPU load', unit: '%', fields: ['cpu'], dec: 0 },
  { id: 'imuhz', label: 'IMU rate', unit: 'Hz', fields: ['imu_hz'], dec: 0 },
  // On/off lanes: each line sits on its own level (0.8 high when on).
  { id: 'outputs', label: 'Recording & power outputs', unit: '', fields: ['recording', 'rail_1', 'rail_2', 'rail_3', 'rail_4', 'rail_5'],
    labels: ['Recording', 'Out 1', 'Out 2', 'Out 3', 'Out 4', 'Out 5'], lanes: true, dec: 0 },
];
const DEFAULT_CHARTS = new Set(['alt', 'vs', 'acc']);
const amax = (a) => a.reduce((m, v) => (v > m ? v : m), -Infinity);
const amin = (a) => a.reduce((m, v) => (v < m ? v : m), Infinity);
const PHASE_TINT = ['transparent', 'transparent', 'rgba(255,122,26,.10)', 'rgba(255,122,26,.05)', 'rgba(255,255,255,.06)', 'rgba(90,158,240,.06)', 'rgba(63,185,80,.06)', 'transparent'];

export default {
  id: 'logs',
  title: 'Logs',
  icon: 'logs',
  group: 'Data',
  offline: true,
  mount(root, ctx) {
    const { fc } = ctx;
    const listHost = h('div');
    const viewer = h('div', { class: 'stack' });

    root.append(pageHeader('Logs', null,
      button('Open file', { icon: 'upload', onClick: async () => {
        const f = await pickFile('.prslog,.bin');
        if (!f) return;
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          openLog(parseLog(bytes), f.name.replace(/\.\w+$/, ''), bytes);
          track('log_open', 'file', { kb: Math.round(bytes.length / 1024) });
        } catch (e) {
          toast(e.message, 'error');
        }
      } }),
      fc.connected && button('Refresh', { icon: 'refresh', onClick: () => loadList() })));

    if (fc.connected) root.append(listHost);
    root.append(viewer);
    viewer.append(panel(null, {}, emptyState('No log open', fc.connected ? 'Pick View on a log above, or open a file from disk.' : 'Open a .prslog file from disk.')));

    async function loadList() {
      let res;
      try {
        res = await fc.listLogs();
      } catch (e) {
        return fill(listHost, panel('On the flight computer', {}, h('p', { class: 'small muted' }, e.message)));
      }
      const tbody = h('tbody', res.logs.slice().reverse().map((l) => h('tr', {},
        h('td', {}, h('span', { class: 'mono' }, l.name), l.reason && h('div', { class: 'tiny muted' }, l.reason)),
        h('td', l.created ? new Date(l.created).toLocaleString() : '—'),
        h('td', { class: 'n' }, l.durationS != null ? fmt.dur(l.durationS * 1000) : '—'),
        h('td', { class: 'n' }, l.maxAlt != null ? `${l.maxAlt.toFixed(0)} m` : '—'),
        h('td', { class: 'n' }, fmt.bytes(l.size)),
        h('td', { class: 'n' }, h('div', { class: 'row', style: { justifyContent: 'flex-end', gap: '4px' } },
          button('View', { small: true, onClick: () => fetchLog(l, 'view') }),
          button('', { small: true, icon: 'download', variant: 'ghost', title: 'Download .prslog', onClick: () => fetchLog(l, 'save') }),
          button('', { small: true, icon: 'trash', variant: 'ghost', title: 'Erase', onClick: async () => {
            const whole = res.eraseAll || l.format === 'prs3-logrec64';
            const n = res.logs.length;
            if (!(await confirmDialog({
              title: whole ? `Erase all ${n} log${n === 1 ? '' : 's'}?` : `Erase ${l.name}?`,
              body: whole ? 'The log flash can only be erased as a whole, so every log on the flight computer is deleted. Download the ones you want first. Only works on the pad or after landing.' : 'This log is deleted from the flight computer.',
              confirm: whole ? 'Erase all' : 'Erase', danger: true,
            }))) return;
            try {
              await fc.eraseLog(l.id);
              loadList();
            } catch (e) {
              toast(e.message, 'error');
            }
          } }))))));
      const usage = `${fmt.bytes(res.used)} of ${fmt.bytes(res.total)} used${res.active ? ' · logging now' : ''}`;
      fill(listHost, panel('On the flight computer', { cls: 'flush', sub: usage, actions: res.logs.length > 0 && button('Download all', { small: true, variant: 'ghost', icon: 'download', onClick: async () => { for (const l of res.logs) await fetchLog(l, 'save'); } }) },
        res.logs.length
          ? h('table', { class: 'table' }, h('thead', h('tr', h('th', 'Log'), h('th', 'Recorded'), h('th', { class: 'n' }, 'Duration'), h('th', { class: 'n' }, 'Max alt'), h('th', { class: 'n' }, 'Size'), h('th', ''))), tbody)
          : emptyState('No logs yet', 'Logs appear here after the blackbox records a session.')));
      listHost.style.marginBottom = '12px';
      // "View latest log" on the Logging tab: open it straight away
      if (sessionStorage.getItem(OPEN_LATEST) && res.logs.length) {
        sessionStorage.removeItem(OPEN_LATEST);
        fetchLog(res.logs[res.logs.length - 1], 'view');
      }
    }

    async function fetchLog(l, action) {
      const prog = h('span', { class: 'small muted' }, 'Downloading 0%');
      const t = h('div', { class: 'toasts', style: { bottom: '80px' } }, h('div', { class: 'toast in' }, prog));
      document.body.append(t);
      try {
        const bytes = await fc.readLog(l.id, l.size, (f) => text(prog, `Downloading ${l.name} ${Math.round(f * 100)}%`));
        // The Foxeer firmware hands out its raw 64-byte flash records (.bin); both open here.
        track('log_open', action === 'save' ? 'fc-save' : 'fc-view', { kb: Math.round(bytes.length / 1024) });
        if (action === 'save') download(`${fc.config.board.name}-${l.name}.${l.format === 'prs3-logrec64' ? 'bin' : 'prslog'}`, bytes);
        else openLog(parseLog(bytes), `${fc.config.board.name}-${l.name}`, bytes);
      } catch (e) {
        toast(`Download failed: ${e.message}`, 'error');
      } finally {
        t.remove();
      }
    }

    let charts = [];
    let map = null;
    let replay = null;
    ctx.onDestroy(() => {
      replay?.destroy();
      charts.forEach((c) => c.destroy());
      map?.destroy();
    });

    function openLog(log, name, raw) {
      replay?.destroy();
      replay = null;
      charts.forEach((c) => c.destroy());
      charts = [];
      map?.destroy();
      map = null;
      const tSec = log.time.map((t) => t - log.time[0]);
      const col = log.columns;
      const t0 = log.time[0] || 0;
      const has = (f) => f in col;
      const max = (f) => (has(f) ? amax(col[f]) : NaN);
      const accMag = has('acc_x') ? col.acc_x.map((x, i) => Math.hypot(x, col.acc_y[i], col.acc_z[i])) : [];

      // bands from phase records
      const bands = [];
      const ph = log.phases.length ? log.phases : [{ t: t0, phase: col.phase?.[0] ?? 0 }];
      for (let i = 0; i < ph.length; i++) {
        const a = ph[i].t - t0;
        const b = (ph[i + 1]?.t ?? log.time.at(-1)) - t0;
        bands.push({ t0: a, t1: b, color: PHASE_TINT[ph[i].phase], label: PHASES[ph[i].phase] });
      }
      const markers = log.events.map((e) => ({ t: e.t - t0, label: e.text }));
      const s = {
        dur: metric('Duration'), alt: metric('Max altitude', { unit: 'm' }), vel: metric('Max speed', { unit: 'm/s' }),
        acc: metric('Peak acceleration', { unit: 'g' }), samples: metric('Samples'), vbat: metric('Min battery', { unit: 'V' }),
      };
      s.dur.set(fmt.dur(tSec.at(-1) || 0));
      s.alt.set(fmt.n(max('alt'), 1));
      s.vel.set(has('vspeed') ? amax(col.vspeed.map(Math.abs)).toFixed(1) : '—');
      s.acc.set(accMag.length ? amax(accMag).toFixed(1) : '—');
      s.samples.set(log.time.length.toLocaleString());
      s.vbat.set(has('vbat') ? amin(col.vbat).toFixed(2) : '—');

      const exports = h('div', { class: 'row' },
        button('CSV', { small: true, icon: 'download', onClick: () => { track('log_export', 'csv'); download(`${name}.csv`, toCSV(log), 'text/csv'); } }),
        button('JSON', { small: true, icon: 'download', onClick: () => { track('log_export', 'json'); download(`${name}.json`, JSON.stringify(toJSON(log)), 'application/json'); } }),
        has('lat') && button('KML track', { small: true, icon: 'download', onClick: () => { track('log_export', 'kml'); download(`${name}.kml`, toKML(log, name), 'application/vnd.google-earth.kml+xml'); } }),
        raw && button('Raw', { small: true, variant: 'ghost', icon: 'download', onClick: () => download(`${name}.prslog`, raw) }));

      const chartArea = h('div', { class: 'stack' });
      const picker = h('div', { class: 'row', style: { gap: '4px' } });
      const shown = new Set([...DEFAULT_CHARTS].filter((id) => CHARTS.find((c) => c.id === id).fields.every(has)));
      const renderCharts = () => {
        charts.forEach((c) => c.destroy());
        charts = [];
        fill(chartArea);
        for (const def of CHARTS.filter((c) => shown.has(c.id))) {
          const host = h('div');
          chartArea.append(h('div', {}, def.fields.length > 1 && h('div', { class: 'small dim', style: { marginBottom: '4px' } }, def.label), host));
          const chart = new LineChart(host, {
            mode: 'static', series: def.fields.map((f, k) => ({ label: def.labels ? def.labels[k] : def.fields.length > 1 ? f.split('_')[1].toUpperCase() : def.label })),
            unit: def.unit, height: def.id === 'alt' ? 220 : 150, decimals: def.dec, forceLegend: def.fields.length > 1,
            onZoom: (v) => charts.forEach((c) => c !== chart && c.setView(v)),
          });
          const data = def.lanes
            ? def.fields.map((f, k) => col[f].map((v) => (def.fields.length - 1 - k) + (v ? 0.8 : 0)))
            : def.fields.map((f) => col[f]);
          chart.setData(tSec, data, { bands, markers });
          charts.push(chart);
        }
      };
      fill(picker, ...CHARTS.filter((c) => c.fields.every(has)).map((c) => {
        const b = h('button', { type: 'button', class: ['chip-toggle', shown.has(c.id) && 'on'] }, c.label);
        b.onclick = () => {
          shown.has(c.id) ? shown.delete(c.id) : shown.add(c.id);
          b.classList.toggle('on');
          renderCharts();
        };
        return b;
      }));

      const evList = h('div', { class: 'events', style: { maxHeight: '320px' } },
        log.events.map((e) => h('div', { class: 'ev ev-info' }, h('span', { class: 'ev-t' }, `${((e.t - t0) / 1000).toFixed(2)}s`), h('span', e.text))));
      const phaseList = h('dl', { class: 'kv small' }, log.phases.flatMap((p) => [h('dt', PHASE_LABEL[PHASES[p.phase]]), h('dd', `T+${((p.t - t0) / 1000).toFixed(2)} s`)]));

      const mapEl = h('div', { class: 'map', style: { height: '300px' } });
      replay = createReplay(log, tSec, { charts: () => charts, map: () => map });
      fill(viewer, 
        panel(name, { sub: `${log.header.board} · fw ${log.header.fw} · ${new Date(log.header.created).toLocaleString()}`, actions: exports },
          h('div', { class: 'metrics' }, Object.values(s))),
        replay.el,
        h('div', { class: 'cols-2', style: { gridTemplateColumns: 'minmax(0,1.8fr) minmax(280px,1fr)' } },
          panel('Plots', { sub: 'Drag to zoom, double-click to reset', actions: null }, h('div', { style: { marginBottom: '12px' } }, picker), chartArea),
          h('div', { class: 'stack' },
            has('lat') && panel('Track', { cls: 'flush' }, mapEl),
            log.phases.length > 0 && panel('Phases', {}, phaseList),
            panel('Events', { cls: 'flush', sub: `${log.events.length}` }, evList))));
      renderCharts();
      if (has('lat')) {
        requestAnimationFrame(() => {
          map = createMap(mapEl, { zoom: 16 });
          const pts = col.lat.map((la, i) => [la, col.lon[i]]).filter(([a, b], i) => (a || b) && (col.fix?.[i] ?? 3) >= 2);
          if (pts.length) {
            map.setHome(...pts[0]);
            map.setCraft(...pts.at(-1));
            map.follow(false);
            map.setTrack(pts);
          }
        });
      }
      viewer.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    if (fc.connected) loadList();
  },
};

function toCSV(log) {
  const names = log.fields.map((f) => f.name);
  const lines = [['time_ms', ...names].join(',')];
  for (let i = 0; i < log.time.length; i++) {
    lines.push([log.time[i], ...names.map((n) => {
      const v = log.columns[n][i];
      return n === 'lat' || n === 'lon' ? v.toFixed(7) : Number.isInteger(v) ? v : v.toFixed(4);
    })].join(','));
  }
  return lines.join('\n');
}

function toJSON(log) {
  return { header: log.header, events: log.events, phases: log.phases.map((p) => ({ ...p, name: PHASES[p.phase] })), time: log.time, columns: log.columns };
}

function toKML(log, name) {
  const c = log.columns;
  const coords = [];
  for (let i = 0; i < log.time.length; i++) {
    if ((c.fix?.[i] ?? 3) < 2 || (!c.lat[i] && !c.lon[i])) continue;
    coords.push(`${c.lon[i].toFixed(7)},${c.lat[i].toFixed(7)},${(c.gps_alt?.[i] ?? 0).toFixed(1)}`);
  }
  const esc = (s) => s.replace(/[<&>]/g, (ch) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' })[ch]);
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(name)}</name>
<Style id="t"><LineStyle><color>ff1a7aff</color><width>3</width></LineStyle></Style>
<Placemark><name>Flight path</name><styleUrl>#t</styleUrl><LineString><extrude>1</extrude><altitudeMode>absolute</altitudeMode><coordinates>${coords.join(' ')}</coordinates></LineString></Placemark>
${coords.length ? `<Placemark><name>Launch</name><Point><coordinates>${coords[0]}</coordinates></Point></Placemark><Placemark><name>Landing</name><Point><coordinates>${coords.at(-1)}</coordinates></Point></Placemark>` : ''}
</Document></kml>`;
}
