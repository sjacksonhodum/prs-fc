import { h, text, fill } from '../ui/dom.js';
import { panel, field, number, select, toggle, button, dot } from '../ui/components.js';
import { pageHeader, onTelemetry } from '../ui/page.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { PYRO_ROLES, PYRO_EVENTS } from '../shared/constants.js';

const ROLE_LABEL = { drogue: 'Drogue', main: 'Main', drogue_backup: 'Drogue backup', main_backup: 'Main backup', airstart: 'Air start', custom: 'Custom' };

function describe(p) {
  if (!p.enabled) return 'Disabled.';
  const delay = p.delayMs ? ` + ${(p.delayMs / 1000).toFixed(1)} s` : '';
  let when;
  switch (p.event) {
    case 'apogee': when = `at apogee${delay}`; break;
    case 'altitude': when = `descending through ${p.altitudeM} m`; break;
    case 'launch_timer': when = `${(p.delayMs / 1000).toFixed(1)} s after launch`; break;
    case 'burnout': when = `at burnout${delay}`; break;
  }
  const locks = [];
  if (p.requireArmed) locks.push('armed');
  if (p.minAltM && p.event !== 'altitude') locks.push(`above ${p.minAltM} m`);
  if (p.maxTiltDeg) locks.push(`tilt under ${p.maxTiltDeg}°`);
  return `Fires ${when} for ${p.fireMs} ms${locks.length ? `, only if ${locks.join(', ')}` : ''}.`;
}

export default {
  id: 'recovery',
  title: 'Flight & recovery',
  icon: 'recovery',
  group: 'Flight',
  section: ['recovery', 'flight'],
  mount(root, ctx) {
    const { fc } = ctx;
    root.append(pageHeader('Flight & recovery', null));

    const liveEls = [];
    const summary = h('ol', { class: 'steps' });
    const renderSummary = () => {
      const enabled = fc.config.recovery.pyro.filter((p) => p.enabled);
      fill(summary, ...(enabled.length ? enabled.map((p) => h('li', h('span', h('b', `P${p.id} ${p.name}: `), describe(p)))) : [h('li', 'No pyro channels enabled.')]));
    };

    const cards = fc.config.recovery.pyro.map((p, i) => {
      const base = `recovery.pyro.${i}`;
      const st = h('span', { class: 'small' });
      const d = dot('off');
      liveEls.push({ p, st, d });
      const desc = h('p', { class: 'small muted' }, describe(p));
      const params = h('div', { class: 'fields' });
      const refresh = () => {
        const cur = fc.config.recovery.pyro[i];
        desc.textContent = describe(cur);
        renderSummary();
      };
      const renderParams = () => {
        const cur = fc.config.recovery.pyro[i];
        fill(params, 
          field('Role', select({ path: `${base}.role`, options: PYRO_ROLES.map((r) => [r, ROLE_LABEL[r]]), onChange: refresh }), { help: 'Drogue and main roles deploy the matching chute in the simulator and emit deploy events for triggers.' }),
          field('Fire when', select({ path: `${base}.event`, options: PYRO_EVENTS, onChange: () => { renderParams(); refresh(); } })),
          cur.event === 'altitude'
            ? field('Altitude', number({ path: `${base}.altitudeM`, min: 0, max: 10000, unit: 'm AGL', onChange: refresh }))
            : field(cur.event === 'launch_timer' ? 'Time after launch' : 'Delay', number({ path: `${base}.delayMs`, min: 0, max: 60000, step: 100, unit: 'ms', onChange: refresh })),
          field('Fire duration', number({ path: `${base}.fireMs`, min: 50, max: 5000, step: 50, unit: 'ms', onChange: refresh })),
          field('Require armed', toggle({ path: `${base}.requireArmed`, onChange: refresh })),
          cur.event !== 'altitude' && field('Minimum altitude', number({ path: `${base}.minAltM`, min: 0, max: 5000, unit: 'm', onChange: refresh }), { help: 'Below this the channel is locked out for the flight. Stops a pad-height apogee firing.' }),
          (cur.role === 'airstart' || cur.maxTiltDeg > 0) && field('Max tilt', number({ path: `${base}.maxTiltDeg`, min: 0, max: 90, unit: '°', onChange: refresh }), { help: '0 disables. Air-start ignition should always have a tilt lockout.' }));
      };
      renderParams();
      return h('div', { class: ['card', !p.enabled && 'disabled'] },
        h('div', { class: 'card-h' },
          toggle({ path: `${base}.enabled`, onChange: () => { refresh(); ctx.rerender(); } }),
          h('span', { class: 'mono muted' }, `P${p.id}`),
          h('input', { class: 'title-input', value: p.name, maxlength: 20, onchange: (e) => { fc.set(`${base}.name`, e.target.value); refresh(); } }),
          h('span', { class: 'row' }, d, st),
          button('Test fire', { small: true, variant: 'ghost', disabled: !fc.config.recovery.testFireAllowed, onClick: async () => {
            if (!(await confirmDialog({ title: `Test fire P${p.id}?`, body: 'The channel fires immediately. Only do this with a test load or bulb connected, never a live charge.', confirm: 'Fire', danger: true, hold: 1500 }))) return;
            const r = await fc.command('pyro_test', { channel: p.id });
            toast(r.msg, r.ok ? 'warn' : 'error');
          } })),
        h('div', { class: 'card-b' }, desc, params));
    });
    renderSummary();

    const safety = panel('Bench safety', {},
      h('div', { class: 'fields' },
        field('Allow test firing', toggle({ path: 'recovery.testFireAllowed', onChange: () => ctx.rerender() }), { help: 'Enables the Test fire buttons while disarmed and on the bench. Turn it off again before flying.' }),
        field('Dry run', toggle({ path: 'recovery.dryRun' }), { help: 'Channels log and announce "would fire" at the right moment but never fire. For first flights on motor ejection, to prove the deployment logic.' })));

    const f = 'flight';
    const detect = panel('Event detection', {},
      h('div', { class: 'fields' },
        field('Launch', h('div', { class: 'row' }, number({ path: `${f}.launchAccelG`, min: 1.2, max: 20, step: 0.1, unit: 'g' }), h('span', { class: 'muted small' }, 'for'), number({ path: `${f}.launchHoldMs`, min: 20, max: 1000, step: 10, unit: 'ms' })), { help: 'Axial acceleration that counts as ignition.' }),
        field('Or altitude above', number({ path: `${f}.launchAltM`, min: 3, max: 200, unit: 'm' }), { help: 'Barometric backup for launch detection.' }),
        field('Burnout below', number({ path: `${f}.burnoutAccelG`, min: -2, max: 2, step: 0.1, unit: 'g' })),
        field('Apogee source', select({ path: `${f}.apogeeMethod`, options: [['baro', 'Barometer (fused)'], ['accel', 'Accelerometer']] })),
        field('Apogee lockout', number({ path: `${f}.apogeeLockoutMs`, min: 0, max: 60000, step: 100, unit: 'ms' }), { help: 'Apogee is ignored this long after launch. Guards against transonic baro spikes.' }),
        field('Descending for', number({ path: `${f}.apogeeSamples`, min: 1, max: 50, unit: '×10 ms' })),
        field('Landed', h('div', { class: 'row' }, number({ path: `${f}.landedVelMs`, min: 0.1, max: 5, step: 0.1, unit: 'm/s' }), h('span', { class: 'muted small' }, 'for'), number({ path: `${f}.landedHoldS`, min: 1, max: 60, unit: 's' }))),
        field('Zero altitude', select({ path: `${f}.groundRef`, options: [['arm', 'When armed'], ['boot', 'At power on']] })),
        field('Allow disarm in flight', toggle({ path: `${f}.disarmInFlight` }), { help: 'Keep off. Disarm commands are rejected from boost to landing.' })));

    root.append(h('div', { class: 'cols-2' },
      h('div', { class: 'stack' }, h('div', { class: 'safety-note' }, 'Short or remove e-matches on the bench. Arming is blocked while an enabled channel is open.'), h('div', { class: 'cards' }, cards)),
      h('div', { class: 'stack' }, panel('Deployment sequence', {}, summary), detect, safety)));

    onTelemetry(ctx, 4, (t) => {
      for (const { p, st, d } of liveEls) {
        const bit = 1 << (p.id - 1);
        const s = !p.enabled ? ['off', 'Disabled'] : t.pyroFired & bit ? ['accent', 'Fired'] : t.pyroCont & bit ? ['ok', 'Continuity'] : ['err', 'Open circuit'];
        d.className = `dot dot-${s[0]}`;
        text(st, s[1]);
      }
    });
  },
};
