// Controls for trigger / condition / action parameters, bound to fc config.
import { h } from './dom.js';
import { select, number, textInput } from './components.js';

export function paramControls(fc, defs, path) {
  const c = fc.config;
  return (defs || []).map((d) => {
    const p = `${path}.${d.key}`;
    if (fc.get(p) === undefined) fc.set(p, d.default);
    let ctl;
    switch (d.kind) {
      case 'rail': ctl = select({ path: p, options: c.power.rails.filter((r) => r.enabled).map((r) => [r.id, r.name]) }); break;
      case 'railstate': ctl = select({ path: p, options: [['on', 'On'], ['idle', 'Idle'], ['off', 'Off']] }); break;
      case 'servo': ctl = select({ path: p, options: c.servos.outputs.filter((x) => x.enabled).map((x) => [x.id, x.name]) }); break;
      case 'osdprofile': ctl = select({ path: p, options: c.osd.profiles.map((x, i) => [i, `${i + 1} · ${x.name}`]) }); break;
      case 'input': ctl = select({ path: p, options: c.io.inputs.map((x) => [x.id, `${x.name}${x.enabled ? '' : ' (off)'}`]) }); break;
      case 'output': ctl = select({ path: p, options: c.io.outputs.map((x) => [x.id, `${x.name}${x.enabled ? '' : ' (off)'}`]) }); break;
      case 'ledtarget': ctl = select({ path: p, options: [['all', 'All LEDs'], ...Array.from({ length: c.leds.count }, (_, i) => [String(i + 1), `LED ${i + 1}`])] }); break;
      case 'select': ctl = select({ path: p, options: d.options }); break;
      case 'text': ctl = textInput({ path: p, max: 24, upper: true }); break;
      case 'color': {
        const input = h('input', { type: 'color', class: 'color-input', value: fc.get(p) || '#ffffff' });
        input.addEventListener('input', () => fc.set(p, input.value));
        ctl = input;
        break;
      }
      default: ctl = number({ path: p, min: d.min, max: d.max, step: d.step, unit: d.unit });
    }
    return h('span', { class: 'param' }, d.label && h('span', { class: 'param-label' }, d.label), ctl);
  });
}
