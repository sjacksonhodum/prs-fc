// First-run popups shown on connect:
//  1. Power board outputs have no names yet -> ask for them (with where each
//     channel comes out on the board), every connect until at least one is named.
//  2. New firmware on this board (first connect after a flash) -> check the
//     sensors and calibrate the accelerometer, once per board and firmware.
import { h, text, fill } from './dom.js';
import { button, dot } from './components.js';
import { modal, toast } from './toast.js';
import { sensorState, sensorStateText } from './page.js';
import { SENSORS } from '../shared/constants.js';

// Where each power board channel comes out (KiCad: ~/Desktop/switch, J2 pin order
// GND VBAT M1 M2 M3 M4 Curr R8). Must match firmware/src/pdb.cpp.
export const PDB_OUTPUTS = {
  1: { conn: 'J10', where: 'top, left edge, upper' },
  2: { conn: 'J20', where: 'top, left edge, middle' },
  3: { conn: 'J30', where: 'top, left edge, lower' },
  4: { conn: 'J40', where: 'bottom, under J10' },
  5: { conn: 'J50', where: 'bottom, under J20' },
};

const SENSOR_KEY = 'prs.sensorCheck';
const ALWAYS = new Set(['GYRO', 'ACC', 'BARO', 'LOG']);

export function needsOutputNames(config) {
  const p = config?.power;
  return !!p?.pdb && Array.isArray(p.rails) && p.rails.length > 0 && p.rails.every((r) => !(r.name || '').trim() && !(r.short || '').trim());
}

const boardKey = (info) => info?.uid || info?.board || 'unknown';

export function needsSensorCheck(info, store = localStorage) {
  if (!info?.fw) return false;
  let seen = {};
  try { seen = JSON.parse(store.getItem(SENSOR_KEY)) || {}; } catch {}
  return seen[boardKey(info)] !== info.fw;
}

function markSensorCheck(info, store = localStorage) {
  let seen = {};
  try { seen = JSON.parse(store.getItem(SENSOR_KEY)) || {}; } catch {}
  seen[boardKey(info)] = info.fw;
  try { store.setItem(SENSOR_KEY, JSON.stringify(seen)); } catch {}
}

// "Nose cam" -> "NOSE"
export const shortFrom = (name) => name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);

export function outputNamesDialog(fc) {
  const rails = fc.config.power.rails;
  const rows = rails.map((r) => {
    const out = PDB_OUTPUTS[r.id] || { conn: '', where: '' };
    const name = h('input', { class: 'input', maxlength: 16, placeholder: r.id === 1 ? 'e.g. Video TX' : 'Not used', value: r.name || '' });
    const short = h('input', { class: 'input mono', maxlength: 4, placeholder: 'auto', value: r.short || '', style: { textTransform: 'uppercase' } });
    const boot = h('input', { type: 'checkbox', checked: r.boot === 'on' });
    const record = h('input', { type: 'checkbox', checked: !!r.record });
    return { r, name, short, boot, record, tr: h('tr', {},
      h('td', { class: 'mono' }, h('b', `CH${r.id}`)),
      h('td', { class: 'small' }, h('span', { class: 'mono' }, out.conn), h('div', { class: 'muted' }, out.where)),
      h('td', { class: 'mono small muted' }, r.pad || r.pin || ''),
      h('td', {}, name), h('td', { style: { width: '72px' } }, short),
      h('td', { class: 'c' }, boot), h('td', { class: 'c' }, record)) };
  });
  const err = h('div', { class: 'firstrun-err' });
  const body = h('div', {},
    h('p', 'The power board\'s outputs have no names yet. Name each one for what you plug into it. Leave a row blank if nothing is connected there. Each output carries battery voltage on pin 1, up to 1 A.'),
    h('table', { class: 'firstrun-table' },
      h('thead', {}, h('tr', {}, ['Ch', 'Connector', 'FC pad', 'Name', 'Label', 'On at power-up', 'On while recording'].map((x) => h('th', x)))),
      h('tbody', {}, rows.map((x) => x.tr))),
    err);
  return modal({
    title: 'Name the power board outputs',
    wide: true,
    body,
    actions: [
      { label: 'Later' },
      { label: 'Save to FC', variant: 'primary', onClick: async () => {
        const next = rows.map(({ r, name, short, boot, record }) => {
          const n = name.value.trim();
          const s = (short.value.trim() || shortFrom(n)).toUpperCase().slice(0, 4);
          return { ...r, name: n, short: n ? s : short.value.trim().toUpperCase().slice(0, 4), boot: boot.checked ? 'on' : 'off', record: record.checked };
        });
        if (next.every((r) => !r.name && !r.short)) { text(err, 'Name at least one output, or choose Later.'); return false; }
        try {
          fc.set('power.rails', next);
          await fc.saveSection('power');
          toast('Output names saved on the FC', 'ok');
          return true;
        } catch (e) {
          text(err, `Saving failed: ${e.message}`);
          return false;
        }
      } },
    ],
  });
}

export function sensorCheckDialog(fc) {
  const list = h('div', { class: 'checks' });
  const paint = (t) => {
    const items = SENSORS.filter((s) => ALWAYS.has(s.key) || (t && sensorState(t, s.bit) !== 'off'));
    fill(list, items.map((s) => {
      const st = t ? sensorState(t, s.bit) : null;
      return h('div', { class: 'check' },
        dot(st ? ({ ok: 'ok', warn: 'warn', err: 'err', off: 'off' })[st] : 'off'),
        h('span', s.label),
        h('span', { class: 'muted small' }, st ? sensorStateText(s.key, st) : 'Waiting for data…'),
        h('span'));
    }));
  };
  paint(fc.telemetry || null);
  const unsub = fc.on('telemetry', paint);

  const calState = h('span', { class: 'small muted' }, 'Not calibrated yet');
  let calibrated = false;
  const waitCalibrated = (ms) => new Promise((resolve) => {
    const off = fc.on('event', (ev) => { if (ev.code === 'calibrated') { off(); clearTimeout(timer); resolve(true); } });
    const timer = setTimeout(() => { off(); resolve(false); }, ms);
  });
  const calBtn = button('Calibrate accelerometer', { variant: 'primary', small: true, onClick: async () => {
    calBtn.disabled = true;
    text(calState, 'Calibrating: keep it still…');
    try {
      const got = waitCalibrated(20000);
      const r = await fc.command('calibrate_acc');
      if (!r.ok) { text(calState, r.msg); return; }
      const ok = /recalibrat/i.test(r.msg) ? await got : true;
      calibrated = ok;
      text(calState, ok ? 'Calibrated ✓' : 'No confirmation from the FC yet: check the event log on Setup');
      calState.className = `small ${ok ? '' : 'muted'}`;
      calState.style.color = ok ? 'var(--ok)' : '';
      if (ok) await fc.reloadConfig().catch(() => {});
    } catch (e) {
      text(calState, `Failed: ${e.message}`);
    } finally { calBtn.disabled = false; }
  } });

  const body = h('div', {},
    h('p', 'New firmware is on this board. Check that each sensor shows Working, then calibrate the accelerometer.'),
    list,
    h('h3', { style: { marginTop: '16px' } }, 'Accelerometer'),
    h('ol', { class: 'firstrun-steps' },
      h('li', 'Stand the rocket (or the FC) upright, nose up.'),
      h('li', 'Keep it completely still.'),
      h('li', 'Press Calibrate and wait for the tick.')),
    h('div', { class: 'row', style: { marginTop: '10px', gap: '10px', alignItems: 'center' } }, calBtn, calState));

  const d = modal({
    title: 'Check sensors and calibrate',
    wide: true,
    body,
    actions: [
      { label: 'Later' },
      { label: 'Done', variant: 'primary', onClick: () => { markSensorCheck(fc.info); if (!calibrated) toast('Sensor check done without calibrating: the FC still levels itself at every power-up on the pad', 'info', 6000); } },
    ],
  });
  d.done.finally(unsub);
  return d;
}

// Run on connect. Closes any open popup if the board goes away.
export async function firstRun(fc) {
  if (fc.sim) return;
  let current = null;
  const offDisc = fc.on('disconnected', () => current?.close(null));
  try {
    if (needsOutputNames(fc.config)) {
      current = outputNamesDialog(fc);
      await current.done;
    }
    if (fc.connected && needsSensorCheck(fc.info)) {
      current = sensorCheckDialog(fc);
      await current.done;
    }
  } finally {
    current = null;
    offDisc();
  }
}
