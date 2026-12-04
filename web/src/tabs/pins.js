// Board pins: the pin map a generic firmware runs with. Import it from
// Betaflight, check it, save it to the FC, and submit it as a target.
import { h, fill, download } from '../ui/dom.js';
import { panel, field, button, toggle, select } from '../ui/components.js';
import { pageHeader, notice } from '../ui/page.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { parseBetaflight, lintPins, emptyPins, normPin, ALIGNS, MCUS } from '../shared/bfimport.js';
import { BOARD_TARGETS } from '../shared/constants.js';
import { REPO } from '../ui/boardrequest.js';

const GROUPS = [
  ['IMU (SPI)', [['imuSck', 'SCK'], ['imuMiso', 'MISO'], ['imuMosi', 'MOSI'], ['imuCs', 'CS']]],
  ['Barometer (I2C)', [['baroSda', 'SDA'], ['baroScl', 'SCL']]],
  ['Log flash (SPI)', [['flashSck', 'SCK'], ['flashMiso', 'MISO'], ['flashMosi', 'MOSI'], ['flashCs', 'CS']]],
  ['Analog OSD chip (SPI)', [['osdSck', 'SCK'], ['osdMiso', 'MISO'], ['osdMosi', 'MOSI'], ['osdCs', 'CS']]],
  ['Other', [['beeper', 'Beeper'], ['led', 'Status LED'], ['vbat', 'Battery ADC'], ['curr', 'Current ADC']]],
];

export function targetFile(p, mcu) {
  return {
    id: p.id, name: p.name || p.id, mcu, firmware: MCUS[mcu], status: 'community', tested_by: '', notes: '',
    pins: { ...p, editable: undefined, configured: undefined },
  };
}

export default {
  id: 'pins',
  title: 'Board pins',
  icon: 'pins',
  section: 'board',
  mount(root, ctx) {
    const { fc } = ctx;
    const editable = !!fc.config.board.pins?.editable;
    const mcu = BOARD_TARGETS[fc.info.board]?.mcu || fc.info.mcu;
    root.append(pageHeader('Board pins', editable
      ? 'This board runs the generic firmware: tell it where everything is wired. Import from Betaflight, check, save, reboot.'
      : 'This board\'s pins are built into its firmware.'));
    const p = { ...emptyPins(), ...structuredClone(fc.config.board.pins || {}) };
    p.uarts ||= [];
    p.pads ||= [];
    const checks = h('div');
    const commit = () => { paintChecks(); };

    function pinInput(key, obj = p) {
      const i = h('input', { class: 'input mono', type: 'text', value: obj[key] || '', placeholder: '—', disabled: !editable, style: { width: '72px' } });
      i.addEventListener('change', () => {
        const v = i.value.trim() ? normPin(i.value) : null;
        if (i.value.trim() && !v) { toast(`"${i.value}" is not a pin like PA4`, 'error'); i.value = obj[key] || ''; return; }
        obj[key] = v;
        i.value = v || '';
        commit();
      });
      return i;
    }

    function paintChecks() {
      const issues = lintPins(p);
      fill(checks, issues.length
        ? h('ul', { class: 'small', style: { margin: 0, paddingLeft: '18px' } }, issues.map((x) => h('li', x)))
        : h('div', { class: 'small', style: { color: 'var(--ok)' } }, 'Looks complete. Save, reboot, then check Sensors and the CLI\'s "status".'));
    }

    // Import
    const ta = h('textarea', { class: 'input mono', rows: 6, placeholder: '# Paste Betaflight\'s `diff all` (or `dump`) here, or the board\'s config.h from github.com/betaflight/config', disabled: !editable });
    const importResult = h('div', { class: 'small' });
    const importPanel = editable && panel('Start from Betaflight', {},
      h('p', { class: 'small dim', style: { marginTop: 0 } }, 'Before flashing PRS-FC, open the Betaflight Configurator\'s CLI, type ', h('code', 'diff all'), ' and copy the output. Already flashed? Use the board\'s ', h('code', 'config.h'), ' from the Betaflight config repository.'),
      ta,
      h('div', { class: 'row', style: { marginTop: '8px', gap: '8px' } },
        button('Import', { small: true, variant: 'primary', onClick: () => {
          const r = parseBetaflight(ta.value);
          if (!r.found.length) return toast('Nothing recognised. Paste the resource / set lines or a config.h.', 'error', 6000);
          if (r.mcu && r.mcu !== mcu) toast(`That board has an ${r.mcu}; this firmware is for the ${mcu}. Flash the matching custom firmware.`, 'error', 8000);
          Object.assign(p, r.pins);
          paintAll();
          fill(importResult, h('span', { style: { color: 'var(--ok)' } }, `Found: ${r.found.join(', ')}.`), r.missing.length ? ` Not found: ${r.missing.join(', ')}.` : '');
        } }),
        importResult));

    // Form
    const form = h('div', { class: 'stack' });
    function paintAll() {
      const idIn = h('input', { class: 'input mono', type: 'text', value: p.id, maxlength: 19, disabled: !editable, placeholder: 'SPEEDYBEEF405V4' });
      idIn.addEventListener('change', () => { p.id = idIn.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''); idIn.value = p.id; commit(); });
      const nameIn = h('input', { class: 'input', type: 'text', value: p.name, maxlength: 23, disabled: !editable, placeholder: 'SpeedyBee F405 V4' });
      nameIn.addEventListener('change', () => { p.name = nameIn.value; });
      const uartBody = h('tbody', p.uarts.map((u, i) => h('tr', {},
        h('td', {}, h('input', { class: 'input mono', type: 'number', min: 1, max: 8, value: u.id, disabled: !editable, style: { width: '56px' }, onchange: (e) => { u.id = Number(e.target.value); commit(); } })),
        h('td', {}, pinInput('rx', u)), h('td', {}, pinInput('tx', u)),
        h('td', {}, editable && button('', { small: true, variant: 'ghost', icon: 'trash', title: 'Remove', onClick: () => { p.uarts.splice(i, 1); paintAll(); } })))));
      const padBody = h('tbody', p.pads.map((pd, i) => h('tr', {},
        h('td', {}, h('input', { class: 'input mono', type: 'text', maxlength: 3, value: pd.name, disabled: !editable, style: { width: '56px' }, onchange: (e) => { pd.name = e.target.value.toUpperCase(); } })),
        h('td', {}, pinInput('pin', pd)),
        h('td', {}, editable && button('', { small: true, variant: 'ghost', icon: 'trash', title: 'Remove', onClick: () => { p.pads.splice(i, 1); paintAll(); } })))));
      fill(form,
        panel('Board', {}, h('div', { class: 'fields' },
          field('Target id', idIn, { help: 'Capital letters, digits and _, like Betaflight\'s board_name. Used for the target file.' }),
          field('Name', nameIn),
          field('MCU', h('span', { class: 'mono small' }, mcu || '?')))),
        h('div', { class: 'cols-2' },
          h('div', { class: 'stack' },
            ...GROUPS.map(([title, keys]) => panel(title, {}, h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap' } },
              keys.map(([k, label]) => h('label', { class: 'stack', style: { gap: '2px' } }, h('span', { class: 'tiny muted' }, label), pinInput(k)))),
            title.startsWith('IMU') && h('div', { class: 'fields', style: { marginTop: '8px' } },
              field('Alignment', select({ value: p.imuAlign, disabled: !editable, options: ALIGNS.map((a, i) => [i, a]), onChange: (v) => { p.imuAlign = Number(v); } }),
                { help: 'Betaflight\'s gyro_1_sensor_align. It only changes which way roll and pitch read: the rocket\'s long axis is learned on the pad.' })),
            title.startsWith('Baro') && h('div', { class: 'fields', style: { marginTop: '8px' } },
              field('Chip', select({ value: p.baroType, disabled: !editable, options: [['auto', 'Detect'], ['DPS310', 'DPS310 / SPL06'], ['BMP280', 'BMP280 / BME280']], onChange: (v) => { p.baroType = v; } }))),
            title === 'Other' && h('div', { class: 'fields', style: { marginTop: '8px' } },
              field('Beeper inverted', toggle({ value: p.beeperInverted, disabled: !editable, onChange: (v) => { p.beeperInverted = v; } }), { help: 'Betaflight beeper_inversion = ON' }),
              field('LED active low', toggle({ value: p.ledInverted, disabled: !editable, onChange: (v) => { p.ledInverted = v; } })),
              field('Voltage scale', h('input', { class: 'input mono', type: 'number', min: 10, max: 1000, value: p.vbatScale, disabled: !editable, style: { width: '80px' }, onchange: (e) => { p.vbatScale = Number(e.target.value); } }), { help: 'Betaflight vbat_scale' }))))),
          h('div', { class: 'stack' },
            panel('UARTs', { sub: 'The radio link, air unit and SmartAudio pick from these on Ports' },
              h('table', { class: 'table table-compact' }, h('thead', h('tr', h('th', 'UART'), h('th', 'RX'), h('th', 'TX'), h('th', ''))), uartBody),
              editable && h('div', { class: 'row', style: { marginTop: '8px', gap: '8px' } },
                button('Add UART', { small: true, icon: 'plus', onClick: () => { p.uarts.push({ id: (p.uarts.at(-1)?.id || 0) + 1, rx: null, tx: null }); paintAll(); } })),
              h('div', { class: 'fields', style: { marginTop: '8px' } },
                field('GPS on', select({ value: p.gpsUart, disabled: !editable, options: [[0, 'No GPS'], ...p.uarts.map((u) => [u.id, `UART${u.id}`])], onChange: (v) => { p.gpsUart = Number(v); commit(); } })))),
            panel('Pads for Pin I/O', { sub: 'Motor and LED pads free for GPIO, the DVR trigger and LEDs' },
              h('table', { class: 'table table-compact' }, h('thead', h('tr', h('th', 'Pad'), h('th', 'Pin'), h('th', ''))), padBody),
              editable && h('div', { class: 'row', style: { marginTop: '8px' } },
                button('Add pad', { small: true, icon: 'plus', onClick: () => { if (p.pads.length < 10) { p.pads.push({ name: `M${p.pads.length + 1}`, pin: null }); paintAll(); } } }))),
            panel('Check', {}, checks))));
      paintChecks();
    }
    paintAll();

    const save = button('Save to FC', { variant: 'primary', icon: 'check', onClick: async () => {
      const issues = lintPins(p).filter((x) => /used by|id|IMU/.test(x));
      if (issues.length) return toast(issues[0], 'error', 6000);
      fc.set('board.pins', structuredClone(p));
      try {
        await fc.saveSection('board');
        if (await confirmDialog({ title: 'Reboot to use the new pins?', body: 'The drivers start with the new pins after a reboot. Then check Sensors, and type "status" in the CLI.', confirm: 'Reboot now' })) await fc.reboot(false);
      } catch (e) { toast(`Save failed: ${e.message}`, 'error', 6000); }
    } });
    const file = () => targetFile(p, mcu);
    const exportBtn = button('Download target file', { onClick: () => download(`${(p.id || 'board').toLowerCase()}.json`, JSON.stringify(file(), null, 2), 'application/json') });
    const submitBtn = button('Submit as target', { onClick: async () => {
      if (!(await confirmDialog({ title: 'Submit this board?', body: 'Only submit a board you have flown or at least tested on the bench: sensors detected, log flash working, GPS and radio link on their UARTs. A GitHub issue opens with the target file filled in.', confirm: 'Open on GitHub' }))) return;
      const q = new URLSearchParams({ template: 'board-target.yml', title: `Board target: ${p.name || p.id}`, board: p.name || p.id, mcu, target: JSON.stringify(file(), null, 2) });
      window.open(`${REPO}/issues/new?${q}`, '_blank', 'noopener');
    } });
    root.append(
      !editable ? notice('Fixed board: these pins are compiled in. Generic boards edit this page.', 'info') : '',
      importPanel || '',
      form,
      h('div', { class: 'row', style: { gap: '8px', marginTop: '12px' } }, editable && save, exportBtn, editable && submitBtn));
  },
};
