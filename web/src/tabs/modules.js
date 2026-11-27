import { h, text, fill } from '../ui/dom.js';
import { panel, toggle, button, pill } from '../ui/components.js';
import { pageHeader, sensorState, sensorStateText, onTelemetry } from '../ui/page.js';
import { SENSORS } from '../shared/constants.js';
import { toast } from '../ui/toast.js';
import { currentIssues, onIssues } from '../ui/notify.js';
import { SENSOR } from '../shared/constants.js';

const uartOf = (c, fn) => c.ports.uarts.find((u) => u.function === fn);
const uartLabel = (c, fn) => { const u = uartOf(c, fn); return u ? `UART${u.id} · ${u.baud.toLocaleString()}` : null; };

// Each module: where it connects, how its live state is read, and where it is configured.
const MODULES = [
  { group: 'Sensors', name: 'IMU', tab: 'imu', bit: SENSOR.GYRO, conn: (c) => `${c.board.sensors.imu.type} · ${c.board.sensors.imu.bus}` },
  { group: 'Sensors', name: 'Barometer', tab: 'baro', bit: SENSOR.BARO, conn: (c) => `${c.board.sensors.baro.type} · ${c.board.sensors.baro.bus}` },
  { group: 'Sensors', name: 'High-g accelerometer', tab: 'ports', conn: (c) => (c.board.sensors.highg.type === 'none' ? null : `${c.board.sensors.highg.type} · ${c.board.sensors.highg.bus}`) },
  { group: 'Sensors', name: 'Magnetometer', tab: 'ports', bit: SENSOR.MAG, conn: (c) => (c.board.sensors.mag.type === 'none' ? null : `${c.board.sensors.mag.type} · ${c.board.sensors.mag.bus}`) },
  { group: 'Sensors', name: 'GPS', tab: 'gps', bit: SENSOR.GPS, conn: (c) => uartLabel(c, 'gps') },
  { group: 'Radio', name: 'ELRS receiver', tab: 'receiver', bit: SENSOR.RX, conn: (c) => uartLabel(c, 'serialrx') },
  { group: 'Radio', name: 'LoRa downlink', tab: 'telemetry', conn: (c) => uartLabel(c, 'lora'), enable: 'telemetry.lora.enabled', needsUart: ['lora', 115200] },
  { group: 'Video', name: 'Camera', tab: 'camera', bit: SENSOR.CAM, conn: (c) => ({ rail: `Rail ${c.recording.railId}`, gpio: `Pin ${c.recording.pin}`, runcam: uartLabel(c, 'runcam') || 'RunCam (no UART)' })[c.recording.method] },
  { group: 'Video', name: 'Video transmitter', tab: 'camera', bit: SENSOR.VTX, conn: (c) => (c.vtx.protocol === 'none' ? null : uartLabel(c, c.vtx.protocol === 'tramp' ? 'vtx_tramp' : 'vtx_smartaudio') || c.vtx.protocol) },
  { group: 'Video', name: 'OSD', tab: 'osd', bit: SENSOR.OSD, conn: (c) => (c.osd.mode === 'analog' ? `Analog · ${c.osd.analogSystem}` : uartLabel(c, 'displayport') || 'Digital (no UART)'), enable: 'osd.enabled' },
  { group: 'Outputs', name: 'Pyro channels', tab: 'recovery', bit: SENSOR.PYRO, conn: (c) => `${c.recovery.pyro.filter((p) => p.enabled).length} of ${c.recovery.pyro.length} enabled` },
  { group: 'Outputs', name: 'Power rails', tab: 'power', conn: (c) => `${c.power.rails.filter((r) => r.enabled).length} rails` },
  { group: 'Outputs', name: 'Servos', tab: 'servos', conn: (c) => { const n = c.servos.outputs.filter((s) => s.enabled).length; return n ? `${n} outputs · ${c.servos.rateHz} Hz` : null; } },
  { group: 'Outputs', name: 'NeoPixel LEDs', tab: 'leds', conn: (c) => `${c.leds.count} LEDs · ${c.leds.pin || 'no pin'}`, enable: 'leds.enabled' },
  { group: 'Outputs', name: 'GPIO outputs', tab: 'io', conn: (c) => { const n = c.io.outputs.filter((x) => x.enabled); return n.length ? n.map((x) => x.pin || '?').join(', ') : null; } },
  { group: 'Outputs', name: 'GPIO inputs', tab: 'io', conn: (c) => { const n = c.io.inputs.filter((x) => x.enabled); return n.length ? n.map((x) => x.pin || '?').join(', ') : null; } },
  { group: 'Video', name: 'DVR trigger', tab: 'camera', conn: (c) => `${c.recording.dvr.pin || 'no pin'} · ${c.recording.dvr.drive === 'open_drain' ? 'open-drain' : 'push-pull'}`, enable: 'recording.dvr.enabled' },
  { group: 'Outputs', name: 'Beeper', tab: 'system', conn: (c) => `Pin ${c.beeper.pin} · ${c.beeper.type}`, enable: 'beeper.enabled' },
  { group: 'Storage', name: 'Blackbox', tab: 'blackbox', bit: SENSOR.LOG, conn: (c) => `${c.board.sensors.flash.type} · ${c.board.sensors.flash.bus}`, enable: 'blackbox.enabled' },
];

const STATE_TEXT = { ok: 'Working', warn: 'Degraded', err: 'Not detected', off: 'Off' };

export default {
  id: 'modules',
  title: 'Modules',
  icon: 'modules',
  group: 'Hardware',
  mount(root, ctx) {
    const { fc } = ctx;
    root.append(pageHeader('Modules', 'Every peripheral, where it connects and whether it is working.'));

    const tbody = h('tbody');
    const live = [];
    const render = () => {
      live.length = 0;
      const issues = currentIssues();
      const c = fc.config;
      let group = null;
      const rows = [];
      for (const m of MODULES) {
        if (m.group !== group) {
          group = m.group;
          rows.push(h('tr', { class: 'row-group' }, h('td', { colspan: 6 }, group)));
        }
        const conn = m.conn(c);
        const enabled = m.enable ? !!fc.get(m.enable) : conn != null;
        const st = h('span', { class: 'row', style: { gap: '6px' } });
        live.push({ m, st, enabled });
        const mine = issues.filter((i) => i.tab === m.tab && i.level !== 'info');
        rows.push(h('tr', { class: !enabled && 'row-off' },
          h('td', { class: 'mod-name' }, m.name),
          h('td', { class: 'mono small dim' }, conn || '—'),
          h('td', {}, st),
          h('td', {}, mine.length ? pill(`${mine.length} issue${mine.length > 1 ? 's' : ''}`, mine.some((i) => i.level === 'error') ? 'err' : 'warn') : ''),
          h('td', {}, m.enable && toggle({ path: m.enable, onChange: (v) => {
            if (v && m.needsUart && !uartOf(fc.config, m.needsUart[0])) {
              const i = fc.config.ports.uarts.findIndex((u) => u.function === 'none');
              if (i >= 0) {
                fc.set(`ports.uarts.${i}.function`, m.needsUart[0]);
                fc.set(`ports.uarts.${i}.baud`, m.needsUart[1]);
                toast(`${m.name} enabled on UART${fc.config.ports.uarts[i].id}`, 'ok');
              } else toast(`${m.name} enabled, but there is no free UART`, 'warn');
            }
            render();
          } })),
          h('td', { class: 'n' }, button('Configure', { small: true, variant: 'ghost', onClick: () => ctx.navigate(m.tab) }))));
      }
      fill(tbody, rows);
      if (fc.telemetry) paint(fc.telemetry);
    };

    function paint(t) {
      for (const { m, st, enabled } of live) {
        let s = enabled ? 'ok' : 'off';
        if (m.bit != null && enabled) {
          const bit = Math.log2(m.bit);
          s = sensorState(t, bit);
        }
        const key = s;
        if (st.dataset.s === key) continue;
        st.dataset.s = key;
        fill(st, h('span', { class: ['dot', `dot-${s}`] }), h('span', { class: 'small' }, m.bit != null && enabled ? sensorStateText(SENSORS.find((x) => 1 << x.bit === m.bit)?.key, s) : !enabled ? STATE_TEXT[s] : 'Configured'));
      }
    }

    root.append(panel(null, { cls: 'flush' }, h('table', { class: 'table modules-table' },
      h('thead', h('tr', h('th', 'Module'), h('th', 'Connection'), h('th', 'Status'), h('th', ''), h('th', 'Enabled'), h('th', ''))), tbody)));
    render();
    ctx.onDestroy(onIssues(render));
    onTelemetry(ctx, 3, paint);
    void text;
  },
};
