import { h, text, fill } from '../ui/dom.js';
import { panel, field, select, toggle, number, button, metric } from '../ui/components.js';
import { pageHeader, onTelemetry } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { createMap } from '../ui/map.js';
import { haversine } from '../shared/osd.js';

const FIX = ['No fix', 'Dead reckoning', '2D', '3D'];

export default {
  id: 'gps',
  title: 'GPS',
  icon: 'gps',
  group: 'Sensors',
  section: 'gps',
  mount(root, ctx) {
    const { fc } = ctx;
    const gpsUart = fc.config.ports.uarts.find((u) => u.function === 'gps');
    root.append(pageHeader('GPS', gpsUart ? `Receiver on UART${gpsUart.id} at ${gpsUart.baud.toLocaleString()} baud.` : 'Not connected.',
      button('Set pad here', { onClick: async () => {
        const r = await fc.command('set_home');
        toast(r.msg, r.ok ? 'ok' : 'error');
      } }),
      button('Clear track', { variant: 'ghost', onClick: () => map?.clearTrack() })));

    const m = {
      fix: metric('Fix'), sats: metric('Satellites'), hdop: metric('HDOP'), lat: metric('Latitude', { unit: '°' }), lon: metric('Longitude', { unit: '°' }),
      alt: metric('Altitude', { unit: 'm MSL' }), spd: metric('Ground speed', { unit: 'm/s' }), crs: metric('Course', { unit: '°' }), dist: metric('From pad', { unit: 'm' }), rate: metric('Update rate', { unit: 'Hz' }),
    };
    const mapEl = h('div', { class: 'map', style: { height: '440px' } });
    const coordCopy = button('Copy coordinates', { small: true, variant: 'ghost', icon: 'copy', onClick: () => {
      const t = fc.telemetry;
      navigator.clipboard?.writeText(`${t.lat.toFixed(7)}, ${t.lon.toFixed(7)}`);
      toast('Coordinates copied', 'ok');
    } });
    const mapPanel = panel('Map', { cls: 'flush', actions: coordCopy }, mapEl);
    let map;

    const satBars = h('div', { class: 'sat-bars' });
    const satSummary = h('span', { class: 'panel-sub' });
    const satPanel = panel('Signal strength', { actions: satSummary }, satBars,
      h('div', { class: 'row small muted', style: { marginTop: '8px', gap: '14px' } },
        h('span', { class: 'row' }, h('span', { class: 'swatch', style: { background: 'var(--accent)', height: '8px', width: '8px' } }), 'Used in fix'),
        h('span', { class: 'row' }, h('span', { class: 'swatch', style: { background: 'var(--text-3)', height: '8px', width: '8px' } }), 'Tracked')));

    const g = 'gps';
    const settings = panel('Settings', {},
      h('div', { class: 'fields' },
        field('Protocol', select({ path: `${g}.protocol`, options: [['ubx', 'u-blox UBX'], ['nmea', 'NMEA']] })),
        field('Auto-configure module', toggle({ path: `${g}.autoConfig` }), { help: 'Sets baud, rate, constellations and dynamic model on every boot (UBX only).' }),
        field('Baud rate', select({ path: `${g}.baud`, options: [9600, 19200, 38400, 57600, 115200, 230400].map((b) => [b, String(b)]) }), { help: 'The FC also scans the common rates, so an unconfigured module is still found. Applies after a reboot.' }),
        field('Update rate', select({ path: `${g}.rateHz`, options: [[1, '1 Hz'], [5, '5 Hz'], [10, '10 Hz'], [18, '18 Hz']] })),
        field('Dynamic model', select({ path: `${g}.dynamicModel`, options: [['airborne4g', 'Airborne < 4 g'], ['airborne2g', 'Airborne < 2 g'], ['portable', 'Portable']] }), { help: 'Use Airborne 4 g. Consumer modules also stop reporting above 515 m/s or 50 km (CoCom).' }),
        field('Constellations', h('div', { class: 'row' }, [['gps', 'GPS'], ['galileo', 'Galileo'], ['glonass', 'GLONASS'], ['beidou', 'BeiDou'], ['sbas', 'SBAS']].map(([k, l]) => toggle({ path: `${g}.constellations.${k}`, label: l })))),
        field('Minimum satellites', number({ path: `${g}.minSats`, min: 4, max: 20 }), { help: 'Below this the GPS flag shows degraded.' }),
        field('Set pad on arm', toggle({ path: `${g}.homeOnArm` }))));

    root.append(h('div', { class: 'stack' },
      h('div', { class: 'metrics' }, Object.values(m)),
      h('div', { class: 'cols-2', style: { gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)' } }, mapPanel, h('div', { class: 'stack' }, satPanel, settings))));

    requestAnimationFrame(() => {
      map = createMap(mapEl, { zoom: 17 });
      ctx.onDestroy(() => map.destroy());
    });

    const loadSats = async () => {
      try {
        const sats = await fc.satellites();
        const used = sats.filter((s) => s.used).length;
        text(satSummary, `${used} used of ${sats.length}`);
        fill(satBars, ...(sats.length ? sats : []).sort((a, b) => b.cno - a.cno).map((s) =>
          h('div', { class: 'sat', title: `${s.gnss} ${s.id}: ${s.cno} dB-Hz, elev ${s.elev}°` },
            h('div', { class: ['sat-bar', s.used && 'used'], style: { height: `${Math.min(100, (s.cno / 50) * 100)}%` } }),
            h('span', { class: 'sat-id' }, s.id))));
        if (!sats.length) fill(satBars, h('div', { class: 'muted small', style: { margin: 'auto' } }, 'No satellites reported'));
      } catch {}
    };
    loadSats();
    ctx.every(2000, loadSats);

    let lastTrack = 0;
    onTelemetry(ctx, 4, (t) => {
      m.fix.set(FIX[t.fix] || '—');
      m.sats.set(t.sats);
      m.hdop.set(t.hdop.toFixed(2));
      m.lat.set(t.fix ? t.lat.toFixed(7) : '—');
      m.lon.set(t.fix ? t.lon.toFixed(7) : '—');
      m.alt.set(t.fix ? t.gpsAlt.toFixed(1) : '—');
      m.spd.set(t.gspeed.toFixed(1));
      m.crs.set(t.course.toFixed(0));
      m.rate.set(fc.status?.gpsRateHz ?? '—');
      const home = fc.status?.home;
      m.dist.set(home && t.fix ? haversine(home.lat, home.lon, t.lat, t.lon).toFixed(0) : '—');
      if (map && t.fix >= 2) {
        map.setCraft(t.lat, t.lon);
        if (home) map.setHome(home.lat, home.lon);
        if (performance.now() - lastTrack > 500) {
          map.addTrack(t.lat, t.lon);
          lastTrack = performance.now();
        }
      }
    });
  },
};
