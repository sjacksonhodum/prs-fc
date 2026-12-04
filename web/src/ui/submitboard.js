// Sharing a working custom board as a target: the pin summary, the GitHub
// issue, the "how it works" popup when a base firmware is picked, and the
// reminder once a base-firmware board is set up.
import { h } from './dom.js';
import { confirmDialog } from './toast.js';
import { REPO } from './boardrequest.js';
import { MCUS, PIN_KEYS } from '../shared/bfimport.js';

export function targetFile(p, mcu) {
  const pins = { ...p };
  delete pins.editable;
  delete pins.configured;
  return { id: p.id, name: p.name || p.id, mcu, firmware: MCUS[mcu], status: 'community', tested_by: '', notes: '', pins };
}

// The pin definitions as a short table, for the dialogs.
export function pinSummary(p) {
  const rows = [
    ['IMU', [p.imuSck, p.imuMiso, p.imuMosi].every(Boolean) ? `SPI ${p.imuSck}/${p.imuMiso}/${p.imuMosi}, CS ${p.imuCs || '—'}` : p.imuCs || '—'],
    ['Barometer', p.baroSda ? `I2C SDA ${p.baroSda}, SCL ${p.baroScl}${p.baroType && p.baroType !== 'auto' ? ` (${p.baroType})` : ''}` : '—'],
    ['Log flash', p.flashCs ? `SPI ${p.flashSck}/${p.flashMiso}/${p.flashMosi}, CS ${p.flashCs}` : '—'],
    ['Analog OSD', p.osdCs ? `CS ${p.osdCs}` : '—'],
    ['UARTs', (p.uarts || []).map((u) => `${u.id}: ${u.rx}/${u.tx}${u.id === p.gpsUart ? ' (GPS)' : ''}`).join(', ') || '—'],
    ['Pads', (p.pads || []).map((d) => `${d.name} ${d.pin}`).join(', ') || '—'],
    ['Other', [p.beeper && `beeper ${p.beeper}`, p.led && `LED ${p.led}`, p.vbat && `battery ${p.vbat}`, p.curr && `current ${p.curr}`].filter(Boolean).join(', ') || '—'],
  ];
  return h('table', { class: 'table table-compact small' }, h('tbody', rows.map(([k, v]) => h('tr', h('td', { class: 'muted' }, k), h('td', { class: 'mono' }, v)))));
}

export function openSubmit(p, mcu) {
  const file = targetFile(p, mcu);
  const q = new URLSearchParams({ template: 'board-target.yml', title: `Board target: ${file.name}`, board: file.name, mcu, target: JSON.stringify(file, null, 2) });
  window.open(`${REPO}/issues/new?${q}`, '_blank', 'noopener');
}

const STEPS = [
  'Before flashing: copy Betaflight\'s CLI "diff all" output (or find the board\'s config.h).',
  'Flash this base firmware, connect, and open Ports & modules → Board pins.',
  'Paste the Betaflight text, Import, check, Save to FC and reboot.',
  'Test: Sensors move, the CLI "status" sees the IMU, baro and flash, "sim" makes a log, GPS and radio work on their UARTs.',
  'Working? Board pins → Submit as target. Your pin definitions go into a GitHub issue; once merged, everyone finds the board by name and its pins are set automatically.',
];

// Shown when a base firmware is picked in the flasher.
export function baseFirmwareInfo(mcu) {
  return confirmDialog({
    title: `Base ${mcu} firmware`,
    body: h('div', { class: 'stack small' },
      h('p', { style: { margin: 0 } }, `One firmware for any ${mcu} flight controller. It has no pin map: you give it one after flashing.`),
      h('ol', { style: { margin: 0, paddingLeft: '18px' } }, STEPS.map((s) => h('li', s))),
      h('p', { class: 'dim', style: { margin: 0 } }, 'Not flight-tested on F4/F7 yet: bench-test before flying.')),
    confirm: 'Got it',
  });
}

// On connect: a base-firmware board with pins set that isn't a target yet.
const KEY = 'prs.submitPrompt';
export async function maybePromptSubmit(fc, communityIds = []) {
  const p = fc.config?.board?.pins;
  if (fc.sim || !fc.info?.generic || !fc.info.boardConfigured || !p?.id || communityIds.includes(p.id)) return;
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  const s = seen[p.id] || { connects: 0, until: 0, never: false };
  s.connects++;
  seen[p.id] = s;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch {} };
  // Not on the first connect after setting it up: give them time to test.
  if (s.never || s.connects < 2 || Date.now() < s.until) return save();
  const never = h('input', { type: 'checkbox' });
  const mcu = Object.keys(MCUS).find((m) => MCUS[m] === fc.info.board) || fc.info.mcu;
  const ok = await confirmDialog({
    title: `Is ${p.name || p.id} working?`,
    body: h('div', { class: 'stack small' },
      h('p', { style: { margin: 0 } }, 'If the sensors, log flash, GPS and radio work, submit this board as a target. Everyone else with it can then pick it by name in the flasher and skip setting up pins. These are the pin definitions that will be sent:'),
      pinSummary(p),
      h('p', { class: 'dim', style: { margin: 0 } }, 'Opens a GitHub issue with the target file filled in; you tick what you tested. You can also do this later from Ports & modules → Board pins.'),
      h('label', { class: 'row', style: { gap: '6px' } }, never, 'Don\'t ask again for this board')),
    confirm: 'Submit on GitHub',
  });
  if (ok) { s.never = true; openSubmit(p, mcu); } else if (never.checked) s.never = true; else s.until = Date.now() + 3 * 86400e3;
  save();
}

export { PIN_KEYS };
