import { h } from '../ui/dom.js';
import { panel, field, select, button, metric, segmented } from '../ui/components.js';
import { pageHeader, onTelemetry } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { LineChart } from '../ui/chart.js';

// ISA density altitude-ish helper for display.
const pressureAlt = (pa) => 44330 * (1 - Math.pow(pa / 101325, 1 / 5.255));

export default {
  id: 'baro',
  title: 'Barometer',
  icon: 'baro',
  group: 'Sensors',
  mount(root, ctx) {
    const { fc } = ctx;
    root.append(pageHeader('Barometer', 'Pressure and the fused altitude estimate used for apogee and deployment.',
      button('Zero altitude here', { onClick: async () => {
        const r = await fc.command('zero_baro');
        toast(r.msg, r.ok ? 'ok' : 'error');
      } })));

    const m = {
      alt: metric('Altitude AGL', { unit: 'm', big: true }),
      vs: metric('Vertical speed', { unit: 'm/s', big: true }),
      p: metric('Pressure', { unit: 'hPa', big: true }),
      temp: metric('Temperature', { unit: '°C', big: true }),
    };
    const sub = { pa: metric('Pressure altitude (ISA)', { unit: 'm' }), max: metric('Max altitude', { unit: 'm' }), gps: metric('GPS altitude', { unit: 'm MSL' }), noise: metric('Noise (1 s)', { unit: 'm RMS' }) };

    let win = 30000;
    const altEl = h('div');
    const vsEl = h('div');
    const pEl = h('div');
    const charts = [];
    const chartsPanel = panel('History', {
      actions: segmented({ value: win, small: true, options: [[10000, '10 s'], [30000, '30 s'], [120000, '2 min']], onChange: (v) => { win = v; charts.forEach((c) => { c.o.windowMs = v; c.request(); }); } }),
    },
    altEl, h('div', { style: { height: '16px' } }), vsEl, h('div', { style: { height: '16px' } }), pEl);
    const alt = new LineChart(altEl, { series: [{ label: 'Altitude', slot: 0 }], unit: 'm', windowMs: win, height: 190, decimals: 2, minSpan: 2 });
    const vs = new LineChart(vsEl, { series: [{ label: 'Vertical speed', slot: 1 }], unit: 'm/s', windowMs: win, height: 140, decimals: 2, minSpan: 1 });
    const pr = new LineChart(pEl, { series: [{ label: 'Pressure', slot: 2 }], unit: 'hPa', windowMs: win, height: 140, decimals: 2, minSpan: 0.2 });
    charts.push(alt, vs, pr);
    ctx.onDestroy(() => charts.forEach((c) => c.destroy()));

    const b = 'board.sensors.baro';
    const settings = panel('Settings', {},
      h('div', { class: 'fields' },
        field('Chip', h('span', { class: 'mono' }, `${fc.config.board.sensors.baro.type} on ${fc.config.board.sensors.baro.bus} @ ${fc.config.board.sensors.baro.addr}`)),
        field('Sample rate', select({ path: `${b}.rateHz`, options: [[25, '25 Hz'], [50, '50 Hz'], [100, '100 Hz']] })),
        field('Ground reference', select({ path: 'flight.groundRef', options: [['arm', 'Zero when armed'], ['boot', 'Zero at power on']] })),
        field('Apogee source', select({ path: 'flight.apogeeMethod', options: [['baro', 'Barometer (fused)'], ['accel', 'Accelerometer']] }))),
      h('p', { class: 'small muted', style: { marginTop: '12px' } }, 'Vent the avionics bay with correctly sized static ports, and shield the sensor from light and airflow. Most bad apogee detections are a sealed or turbulent bay.'));

    root.append(h('div', { class: 'stack' },
      h('div', { class: 'dash-hero' }, Object.values(m)),
      h('div', { class: 'cols-2', style: { gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)' } },
        chartsPanel,
        h('div', { class: 'stack' }, panel('Derived', {}, h('div', { class: 'metrics' }, Object.values(sub))), settings))));

    const recent = [];
    ctx.on('telemetry', (t) => {
      alt.push(t.t, [t.alt]);
      vs.push(t.t, [t.vspeed]);
      pr.push(t.t, [t.pressure / 100]);
      recent.push(t.alt);
      if (recent.length > 30) recent.shift();
    });
    onTelemetry(ctx, 6, (t) => {
      m.alt.set(t.alt.toFixed(2));
      m.vs.set(t.vspeed.toFixed(2));
      m.p.set((t.pressure / 100).toFixed(2));
      m.temp.set(t.baroTemp.toFixed(1));
      sub.pa.set(pressureAlt(t.pressure).toFixed(1));
      sub.max.set(t.maxAlt.toFixed(1));
      sub.gps.set(t.fix >= 3 ? t.gpsAlt.toFixed(1) : '—');
      const mean = recent.reduce((a, b2) => a + b2, 0) / (recent.length || 1);
      sub.noise.set(Math.sqrt(recent.reduce((a, v) => a + (v - mean) ** 2, 0) / (recent.length || 1)).toFixed(2));
    });
  },
};
