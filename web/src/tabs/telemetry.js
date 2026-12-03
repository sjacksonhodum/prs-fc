import { h, text, fill } from '../ui/dom.js';
import { panel, metric } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { fromHex } from '../shared/hex.js';
import { decodeCustom, FLIGHT_STATES, CRSF_CUSTOM } from '../shared/prs3.js';
import { MavParser } from '../shared/mavlink.js';

const ago = (ms) => (ms == null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const deg = (r) => `${(r * 57.29578).toFixed(1)}°`;

const LORA_KINDS = {
  fast: 'Altitude, speed, IMU, attitude, battery',
  status: 'GPS, maxima, link, health, outputs',
  event: 'Launch, apogee, command ACKs (sent 3×)',
};

// One line of decoded values from a frame's bytes.
function summary(kind, hex) {
  const bytes = fromHex(hex);
  if (bytes[0] === 0xc8 && bytes[2] === CRSF_CUSTOM) {
    const m = decodeCustom(bytes.subarray(3, bytes[1] + 1));
    if (m?.type === 'fast') return `${FLIGHT_STATES[m.state] || '?'} · ${m.alt.toFixed(1)} m · ${m.vel.toFixed(1)} m/s · ${m.vbat.toFixed(2)} V`;
    if (m?.type === 'status') return `${m.sats} sats · ${m.lat.toFixed(5)}, ${m.lon.toFixed(5)} · max ${m.maxAlt.toFixed(0)} m`;
    if (m?.type === 'event') return m.text;
    return '';
  }
  let msg;
  new MavParser((x) => { msg = x; }).push(bytes);
  if (!msg) return '';
  const f = msg.fields;
  switch (msg.name) {
    case 'HEARTBEAT': return `${FLIGHT_STATES[f.custom_mode] || f.custom_mode} · ${f.base_mode & 128 ? 'armed' : 'disarmed'}`;
    case 'ATTITUDE': return `roll ${deg(f.roll)} · pitch ${deg(f.pitch)} · yaw ${deg(f.yaw)}`;
    case 'GLOBAL_POSITION_INT': return `${(f.lat * 1e-7).toFixed(5)}, ${(f.lon * 1e-7).toFixed(5)} · ${(f.relative_alt / 1000).toFixed(1)} m AGL`;
    case 'GPS_RAW_INT': return `fix ${f.fix_type} · ${f.satellites_visible} sats`;
    case 'VFR_HUD': return `${f.alt.toFixed(1)} m · ${f.climb.toFixed(1)} m/s`;
    case 'SYS_STATUS': return `${(f.voltage_battery / 1000).toFixed(2)} V · CPU ${(f.load / 10).toFixed(0)}%`;
    case 'STATUSTEXT': return f.text;
    case 'NAMED_VALUE_FLOAT': case 'NAMED_VALUE_INT': return `${f.name} = ${+f.value.toFixed(2)}`;
    case 'COMMAND_ACK': return `command ${f.command}: ${f.result === 0 ? 'accepted' : `result ${f.result}`}`;
    case 'PARAM_VALUE': return `${f.param_id} = ${+f.param_value.toFixed(3)}`;
    default: return msg.name.toLowerCase();
  }
}

export default {
  id: 'telemetry',
  title: 'Telemetry',
  icon: 'telemetry',
  group: 'Hardware',
  section: 'telemetry',
  mount(root, ctx) {
    const { fc } = ctx;
    root.append(pageHeader('Telemetry', 'What the flight computer sends over its radio link, decoded from the bytes it actually sent.'));

    const m = {
      mode: metric('Link'), budget: metric('Budget', { unit: 'B/s' }), sent: metric('Sent', { unit: 'frames' }),
      radio: metric('Radio'), ground: metric('Ground'), errors: metric('Bad frames in'),
    };
    const statusPanel = panel('Link status', { sub: h('span') }, h('div', { class: 'metrics' }, Object.values(m)));
    const body = h('tbody');
    const framesPanel = panel('Sent frames', { cls: 'flush', sub: 'Per type, with the last one decoded' },
      h('table', { class: 'table table-compact' },
        h('thead', h('tr', h('th', 'Type'), h('th', 'Last values'), h('th', { class: 'n' }, 'Rate'), h('th', { class: 'n' }, 'Sent'), h('th', { class: 'n' }, 'Age'))), body));
    root.append(h('div', { class: 'stack' }, statusPanel, framesPanel));

    const poll = async () => {
      let d;
      try { d = (await fc.downlink()).link; } catch { return; }
      if (!d) return;
      const mav = d.mode === 'mavlink';
      fill(statusPanel.querySelector('.panel-sub'), `${d.pads || ''}${d.baud ? ` · ${d.baud} baud` : ''}`);
      m.mode.set(mav ? 'MAVLink' : 'LoRa');
      m.budget.set(d.bytesPerSec ?? '—');
      m.sent.set(d.txFrames ?? 0);
      m.radio.set(d.radioAgeMs != null && d.radioAgeMs < 3000 ? 'OK' : mav ? 'no status' : 'not heard');
      m.ground.set(d.linkUp ? 'heard' : 'not heard');
      m.errors.set(d.crcErrors ?? 0);
      const frames = Object.entries(d.frames || {});
      fill(body, frames.length
        ? frames.map(([k, f]) => h('tr', { style: { opacity: f.ageMs > 3000 ? 0.45 : 1 } },
          h('td', {}, h('div', { class: 'mono' }, k), LORA_KINDS[k] && h('div', { class: 'tiny muted' }, LORA_KINDS[k])),
          h('td', { class: 'small', title: f.hex }, summary(k, f.hex)),
          h('td', { class: 'n mono' }, f.rateHz ? `${f.rateHz.toFixed(1)} Hz` : '—'),
          h('td', { class: 'n mono' }, f.count),
          h('td', { class: 'n small muted' }, ago(f.ageMs))))
        : h('tr', h('td', { colspan: 5, class: 'muted small', style: { padding: '12px 14px' } },
          mav ? 'Nothing sent yet. Is the MAVLink radio wired to the link UART?' : 'Nothing sent yet. Is the rocket Heltec powered and wired to the link UART (its pin 7 to the FC R pad, pin 6 to T)?')));
    };
    poll();
    ctx.every(500, poll);
  },
};
