import { h, text, fill } from '../ui/dom.js';
import { panel, button } from '../ui/components.js';
import { pageHeader, sensorState, onTelemetry } from '../ui/page.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { currentIssues } from '../ui/notify.js';
import { FLAG, SENSOR } from '../shared/constants.js';
import { tiltDeg } from '../shared/osd.js';
import { logFieldsFor, recordSize } from '../shared/logformat.js';

const KEY = 'prs.checklist';
const DEFAULT_ITEMS = [
  'Recovery: chutes packed, shock cords attached',
  'Ejection charges loaded, shear pins installed',
  'Motor installed and retained',
  'Avionics bay sealed, static ports clear',
  'Rocket on the rail, rail buttons seated',
  'Range clear, RSO / LCO approval',
  'Igniter installed (last)',
];

function loadItems() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(v)) return v;
  } catch {}
  return DEFAULT_ITEMS.map((t) => ({ text: t, done: false }));
}
const saveItems = (items) => localStorage.setItem(KEY, JSON.stringify(items));

// Automatic checks. Each returns [state, detail] with state pass | warn | fail | na.
function checks(fc, t, s) {
  const c = fc.config;
  const has = (fn) => c.ports.uarts.some((u) => u.function === fn);
  const errs = currentIssues().filter((i) => i.level === 'error');
  const cells = c.power.cells;
  const bb = c.blackbox;
  const flightBytes = recordSize(logFieldsFor(bb.fields)) * (bb.ratePadHz * 300 + bb.rateFlightHz * 30 + bb.rateDescentHz * 150);
  const enabledPyro = c.recovery.pyro.filter((p) => p.enabled);
  const openPyro = enabledPyro.filter((p) => !(t.pyroCont & (1 << (p.id - 1))));
  return [
    ['Configuration', errs.length ? ['fail', `${errs.length} setup error${errs.length > 1 ? 's' : ''}. Open the notification bell.`] : ['pass', 'No setup errors']],
    ['Saved to FC', fc.dirty.size || s?.unsavedOnFc ? ['fail', 'Unsaved changes. Save before flying.'] : ['pass', 'Everything is saved']],
    ['Flight sensors', ['GYRO', 'ACC', 'BARO'].every((k) => sensorState(t, Math.log2(SENSOR[k])) === 'ok') ? ['pass', 'Gyro, accelerometer and barometer working'] : ['fail', 'A flight sensor is missing or unhealthy']],
    ['Pyro mode', c.recovery.dryRun ? ['warn', 'Dry run: channels will not fire'] : ['pass', 'Live']],
    ['Pyro continuity', !enabledPyro.length ? ['warn', 'No pyro channels enabled'] : openPyro.length ? ['fail', `Open: ${openPyro.map((p) => `P${p.id} ${p.name}`).join(', ')}`] : ['pass', enabledPyro.map((p) => `P${p.id}`).join(' ') + ' good']],
    ['Battery', t.vbat / cells < c.power.critCell ? ['fail', `${(t.vbat / cells).toFixed(2)} V/cell, below critical`] : t.vbat / cells < c.power.warnCell + 0.15 ? ['warn', `${(t.vbat / cells).toFixed(2)} V/cell. Is it charged?`] : ['pass', `${t.vbat.toFixed(2)} V (${(t.vbat / cells).toFixed(2)} V/cell)`]],
    ['GPS', !has('gps') ? ['na', 'No GPS configured'] : t.fix >= 3 && t.sats >= c.gps.minSats ? ['pass', `3D fix, ${t.sats} satellites, HDOP ${t.hdop.toFixed(1)}`] : ['warn', `${t.fix >= 3 ? '3D' : 'No'} fix, ${t.sats} satellites. Recovery will be harder.`]],
    ['Radio link', !has('lora') && !has('mavlink') ? ['na', 'No radio link configured'] : t.lq >= 70 ? ['pass', `Ground heard, ${t.rssi} dBm`] : ['warn', 'The ground station is not heard yet']],
    ['Log storage', !bb.enabled ? ['fail', 'Blackbox is off'] : t.logTotal - t.logUsed < flightBytes ? ['fail', `Needs about ${Math.round(flightBytes / 1024)} KB, ${Math.round((t.logTotal - t.logUsed) / 1024)} KB free`] : ['pass', `${Math.floor((t.logTotal - t.logUsed) / flightBytes)} flights of space`]],
    ['Camera', !autoRec(c) ? ['warn', 'No program starts recording on arm or launch'] : sensorState(t, Math.log2(SENSOR.CAM)) === 'ok' ? ['pass', `Starts on ${autoRec(c)}${c.recording.timeout.enabled ? `, stops after ${Math.round(c.recording.timeout.durationS / 60)} min` : ''}`] : ['warn', 'Camera is not powered']],
    ['On the rail', tiltDeg(t.q) <= 20 ? ['pass', `Tilt ${tiltDeg(t.q).toFixed(1)}°`] : ['warn', `Tilt ${tiltDeg(t.q).toFixed(0)}°. Is the rocket vertical?`]],
    ['Arming', t.flags & FLAG.ARMED ? ['pass', 'Armed'] : s?.armingBlockers?.length ? ['fail', s.armingBlockers.join(', ').replace(/_/g, ' ')] : ['pass', 'Ready to arm']],
  ];
}

const autoRec = (c) => c.triggers.find((t) => t.enabled && ['arm', 'launch'].includes(t.event.type) && t.actions.some((a) => a.type === 'record' && a.params.state === 'start'))?.event.type;

const MARK = { pass: '✓', warn: '!', fail: '✕', na: '–' };

export default {
  id: 'checklist',
  title: 'Checklist',
  icon: 'checklist',
  group: 'Fly',
  mount(root, ctx) {
    const { fc } = ctx;
    let items = loadItems();

    const verdict = h('div', { class: 'verdict' });
    const armBtn = button('Arm', { variant: 'danger', onClick: async () => {
      if (!(await confirmDialog({ title: 'Arm flight computer?', body: 'Pyro channels become live and launch detection starts.', confirm: 'Arm', danger: true, hold: 900 }))) return;
      const r = await fc.command('arm');
      toast(r.msg, r.ok ? 'warn' : 'error');
    } });
    root.append(pageHeader('Pre-flight', null, armBtn));

    const autoList = h('div', { class: 'checks' });
    const manualList = h('div', { class: 'checks' });
    const addInput = h('input', { class: 'input grow', placeholder: 'Add a checklist item', maxlength: 80 });
    addInput.onkeydown = (e) => {
      if (e.key !== 'Enter' || !addInput.value.trim()) return;
      items.push({ text: addInput.value.trim(), done: false });
      addInput.value = '';
      saveItems(items);
      renderManual();
    };

    function renderManual() {
      fill(manualList, items.map((it, i) => h('label', { class: ['check', 'check-manual', it.done && 'check-done'] },
        h('input', { type: 'checkbox', checked: it.done, onchange: (e) => { it.done = e.target.checked; saveItems(items); renderManual(); update(); } }),
        h('span', { class: 'check-name' }, it.text),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost btn-icon check-del', title: 'Remove', onclick: (e) => { e.preventDefault(); items.splice(i, 1); saveItems(items); renderManual(); update(); } }, '×'))));
    }
    renderManual();

    root.append(verdict, h('div', { class: 'cols-2' },
      panel('Flight computer', { sub: 'Live' }, autoList),
      panel('Checklist', {
        sub: 'Saved in this browser',
        actions: h('div', { class: 'row', style: { gap: '4px' } },
          button('Uncheck all', { small: true, variant: 'ghost', onClick: () => { items.forEach((i) => (i.done = false)); saveItems(items); renderManual(); update(); } }),
          button('Defaults', { small: true, variant: 'ghost', onClick: () => { items = DEFAULT_ITEMS.map((t) => ({ text: t, done: false })); saveItems(items); renderManual(); update(); } })),
      }, manualList, h('div', { class: 'row', style: { marginTop: '10px' } }, addInput))));

    function update() {
      const t = fc.telemetry;
      if (!t) return;
      const list = checks(fc, t, fc.status);
      fill(autoList, list.map(([name, [st, detail]]) => h('div', { class: ['check', `check-${st}`] },
        h('span', { class: 'check-mark' }, MARK[st]),
        h('span', { class: 'check-name' }, name),
        h('span', { class: 'check-detail' }, detail))));
      const fails = list.filter(([, [st]]) => st === 'fail').length;
      const warns = list.filter(([, [st]]) => st === 'warn').length;
      const open = items.filter((i) => !i.done).length;
      const armed = t.flags & FLAG.ARMED;
      const go = !fails && !open;
      verdict.className = `verdict ${armed ? 'verdict-armed' : go ? 'verdict-go' : 'verdict-hold'}`;
      fill(verdict,
        h('span', { class: 'verdict-word' }, armed ? 'ARMED' : go ? 'GO' : 'NO GO'),
        h('span', { class: 'verdict-detail' }, armed ? 'Pyro channels are live.' : [
          fails ? `${fails} check${fails > 1 ? 's' : ''} failing` : 'Flight computer ready',
          warns ? `${warns} warning${warns > 1 ? 's' : ''}` : null,
          open ? `${open} checklist item${open > 1 ? 's' : ''} open` : 'Checklist complete',
        ].filter(Boolean).join(' · ')));
      armBtn.disabled = !!armed || !!fails;
      text(armBtn.querySelector('span:last-child'), open && !fails ? 'Arm anyway' : 'Arm');
    }
    onTelemetry(ctx, 2, update);
    ctx.on('dirty', update);
  },
};
