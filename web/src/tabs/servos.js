import { h, text, fill } from '../ui/dom.js';
import { panel, field, number, select, toggle, textInput, button, segmented } from '../ui/components.js';
import { pageHeader, notice, onTelemetry } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { pinRef } from '../ui/pinref.js';
import { BOARD_TARGETS, MAX_SERVOS, FLAG, TRIGGER_EVENTS } from '../shared/constants.js';

const MODES = [
  ['rc', 'RC channel passthrough'],
  ['event', 'Move on flight event'],
  ['fixed', 'Hold centre'],
  ['stabilize', 'Gyro stabilise (experimental)'],
];

// Small dial: maps 1000..2000 us to -45..+45 degrees.
function dial() {
  const arm = h('svg:line', { x1: 32, y1: 32, x2: 32, y2: 8, stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round' });
  const svg = h('svg:svg', { width: 64, height: 40, viewBox: '0 0 64 40', class: 'servo-dial' },
    h('svg:path', { d: 'M 9 32 A 23 23 0 0 1 55 32', fill: 'none', stroke: 'var(--line-2)', 'stroke-width': 2 }),
    arm,
    h('svg:circle', { cx: 32, cy: 32, r: 3.5, fill: 'currentColor' }));
  svg.set = (us) => {
    const a = us ? ((us - 1500) / 500) * 45 : 0;
    arm.setAttribute('transform', `rotate(${Math.max(-60, Math.min(60, a))} 32 32)`);
    svg.style.opacity = us ? 1 : 0.35;
  };
  return svg;
}

export default {
  id: 'servos',
  title: 'Servos',
  icon: 'servo',
  group: 'Hardware',
  section: 'servos',
  mount(root, ctx) {
    const { fc } = ctx;
    const pins = BOARD_TARGETS[fc.config.board.target].servoPins || [];

    root.append(pageHeader('Servos', 'Deploy latches, airbrakes, canards. Bench tests only work disarmed.',
      button('Release all tests', { icon: 'stop', onClick: async () => {
        const r = await fc.command('servo_release');
        toast(r.msg, 'ok');
        tests.forEach((x) => x.reset());
      } })));
    root.append(h('div', { class: 'safety-note', style: { marginBottom: '12px' } }, 'Disconnect linkages before testing. Endpoints are hard limits.'));

    const global = panel('Outputs', {},
      h('div', { class: 'fields' },
        field('Update rate', select({ path: 'servos.rateHz', options: [[50, '50 Hz (analog servos)'], [100, '100 Hz'], [200, '200 Hz'], [333, '333 Hz (digital servos)']] }), { help: 'Analog servos can overheat above 50 Hz.' }),
        field('Outputs active', segmented({ path: 'servos.activeWhen', small: true, options: [['always', 'Always'], ['armed', 'Only when armed']] }), { help: 'When inactive, no pulse is sent and most servos go limp.' })));

    const liveRows = [];
    const tests = [];
    const cards = h('div', { class: 'cards' });

    const renderCards = () => {
      liveRows.length = 0;
      tests.length = 0;
      fill(cards, fc.config.servos.outputs.map((sv, i) => card(sv, i)));
    };

    function card(sv, i) {
      const base = `servos.outputs.${i}`;
      const modeBox = h('div', { class: 'fields' });
      const renderMode = () => {
        const m = fc.get(`${base}.mode`);
        fill(modeBox, [
          m === 'rc' && field('Channel', select({ path: `${base}.channel`, options: Array.from({ length: 16 }, (_, k) => [k + 1, k < 4 ? `CH${k + 1}` : `AUX ${k - 3} (ch ${k + 1})`]) })),
          m === 'event' && field('Event', select({ path: `${base}.event`, options: TRIGGER_EVENTS.filter((e) => !e.params).map((e) => [e.id, e.label]) }), { help: 'Resets to the "before" position every time you arm.' }),
          m === 'event' && field('Position', h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'before'), number({ path: `${base}.before`, min: 500, max: 2500, step: 10, unit: 'µs' }), h('span', { class: 'muted small' }, 'after'), number({ path: `${base}.after`, min: 500, max: 2500, step: 10, unit: 'µs' }))),
          m === 'stabilize' && field('Axis', segmented({ path: `${base}.axis`, small: true, options: [['roll', 'Roll'], ['pitch', 'Pitch'], ['yaw', 'Yaw']] })),
          m === 'stabilize' && field('Gain', number({ path: `${base}.gain`, min: 0, max: 50, step: 0.1, unit: 'µs per °/s' }), { help: 'Rate damping during boost and coast only, centred otherwise. Untested in flight: validate on the bench and in sim first.' }),
        ]);
      };
      renderMode();

      const d = dial();
      const out = h('span', { class: 'mono' }, '—');
      liveRows.push({ sv, d, out });

      // test slider
      const slider = h('input', { type: 'range', min: sv.min, max: sv.max, step: 5, value: sv.center, class: 'grow', disabled: !sv.enabled, 'aria-label': `${sv.name} test position` });
      const sliderVal = h('span', { class: 'mono small', style: { minWidth: '56px', textAlign: 'right' } }, 'off');
      let pending = null;
      const send = (us) => {
        clearTimeout(pending);
        pending = setTimeout(async () => {
          const r = await fc.command('servo_test', { id: sv.id, us });
          if (!r.ok) toast(r.msg, 'error');
        }, 30);
      };
      slider.oninput = () => {
        text(sliderVal, `${slider.value} µs`);
        send(Number(slider.value));
      };
      const reset = () => {
        slider.value = sv.center;
        text(sliderVal, 'off');
      };
      tests.push({ reset });
      const jump = (us) => {
        slider.value = us;
        slider.oninput();
      };

      return h('div', { class: ['card', !sv.enabled && 'disabled'] },
        h('div', { class: 'card-h' },
          toggle({ path: `${base}.enabled`, onChange: () => renderCards() }),
          h('span', { class: 'mono muted' }, `S${sv.id}`),
          h('input', { class: 'title-input', value: sv.name, maxlength: 24, onchange: (e) => fc.set(`${base}.name`, e.target.value) }),
          d, out,
          button('', { icon: 'trash', small: true, variant: 'ghost', title: 'Remove', onClick: () => {
            fc.set('servos.outputs', fc.config.servos.outputs.filter((_, k) => k !== i));
            renderCards();
          } })),
        h('div', { class: 'card-b' },
          h('div', { class: 'fields' },
            field('Output pin', pinRef(ctx, sv.pin), { help: 'Servos need a timer pin: a motor pad.' }),
            field('Endpoints', h('div', { class: 'row' },
              number({ path: `${base}.min`, min: 500, max: 2500, step: 10, unit: 'min' }),
              number({ path: `${base}.center`, min: 500, max: 2500, step: 10, unit: 'centre' }),
              number({ path: `${base}.max`, min: 500, max: 2500, step: 10, unit: 'max' }))),
            field('Reverse', toggle({ path: `${base}.reverse` })),
            field('Source', select({ path: `${base}.mode`, options: MODES, onChange: renderMode }))),
          modeBox,
          h('div', { class: 'hr', style: { margin: '2px 0' } }),
          h('div', { class: 'row' },
            h('span', { class: 'small dim', style: { width: '40px' } }, 'Test'),
            slider, sliderVal),
          h('div', { class: 'row', style: { gap: '4px' } },
            button('Min', { small: true, variant: 'ghost', disabled: !sv.enabled, onClick: () => jump(sv.min) }),
            button('Centre', { small: true, variant: 'ghost', disabled: !sv.enabled, onClick: () => jump(sv.center) }),
            button('Max', { small: true, variant: 'ghost', disabled: !sv.enabled, onClick: () => jump(sv.max) }),
            button('Sweep', { small: true, variant: 'ghost', disabled: !sv.enabled, onClick: async () => {
              const r = await fc.command('servo_sweep', { id: sv.id });
              if (!r.ok) toast(r.msg, 'error');
            } }),
            button('Release', { small: true, variant: 'ghost', disabled: !sv.enabled, onClick: async () => {
              reset();
              await fc.command('servo_test', { id: sv.id, us: null });
            } }))));
    }
    renderCards();

    const addBtn = button('Add servo', { icon: 'plus', small: true, onClick: () => {
      const list = fc.config.servos.outputs;
      if (list.length >= MAX_SERVOS) return toast(`Maximum of ${MAX_SERVOS} outputs`, 'warn');
      const used = new Set(list.map((s) => s.id));
      let id = 1;
      while (used.has(id)) id++;
      fc.set('servos.outputs', [...list, { id, enabled: true, name: `Servo ${id}`, pin: '', min: 1000, center: 1500, max: 2000, reverse: false, mode: 'rc', channel: 8 + id, event: 'apogee', before: 1000, after: 2000, axis: 'roll', gain: 2 }].sort((a, b) => a.id - b.id));
      renderCards();
    } });

    const armedNote = h('p', { class: 'small muted' });
    const help = panel('Using servos with the rest of the system', {},
      h('dl', { class: 'kv small' },
        h('dt', 'Triggers'), h('dd', { style: { textAlign: 'left', fontFamily: 'inherit' } }, 'The "Move servo" action holds a servo at a position until the next arm. Example: open a latch when the recording times out.'),
        h('dt', 'Events'), h('dd', { style: { textAlign: 'left', fontFamily: 'inherit' } }, 'Event mode is the simplest servo deployment: closed before, open after apogee or main deploy.'),
        h('dt', 'Priority'), h('dd', { style: { textAlign: 'left', fontFamily: 'inherit' } }, 'Bench test, then trigger hold, then the source mode.')),
      armedNote);

    root.append(h('div', { class: 'cols-2', style: { gridTemplateColumns: 'minmax(0,1.6fr) minmax(280px,1fr)' } },
      panel('Servo outputs', { actions: addBtn, sub: `${fc.config.servos.outputs.length} of ${MAX_SERVOS}` }, cards),
      h('div', { class: 'stack' }, global, help)));

    onTelemetry(ctx, 20, (t) => {
      for (const { sv, d, out } of liveRows) {
        const us = t.servo?.[sv.id - 1] ?? 0;
        d.set(sv.enabled ? us : 0);
        text(out, sv.enabled ? (us ? `${us} µs` : 'no pulse') : 'disabled');
      }
      text(armedNote, t.flags & FLAG.ARMED ? 'Armed: bench tests are blocked and overrides were released.' : '');
    });
  },
};
