import { h, text } from '../ui/dom.js';
import { panel, field, toggle, button, segmented } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { pinRef } from '../ui/pinref.js';
import { relatedPrograms } from '../ui/programs.js';

export default {
  id: 'beeper',
  title: 'Beeper',
  icon: 'config',
  section: 'beeper',
  mount(root, ctx) {
    const { fc } = ctx;
    const b = 'beeper';
    const state = h('span', { class: 'mono small muted' });
    root.append(pageHeader('Beeper', 'Buzzer hardware and test. When it beeps is up to programs.',
      state,
      button('Beep', { onClick: () => { fc.command('buzzer', { pattern: 'short' }); setTimeout(() => fc.command('buzzer', { pattern: 'off' }), 400); } }),
      button('Locator', { onClick: () => fc.command('buzzer', { pattern: 'beacon' }) }),
      button('Stop', { variant: 'ghost', onClick: () => fc.command('buzzer', { pattern: 'off' }) })));
    const hw = panel('Hardware', {},
      h('div', { class: 'fields' },
        field('Enabled', toggle({ path: `${b}.enabled` })),
        field('Pin', pinRef(ctx, fc.config.beeper.pin)),
        field('Type', segmented({ path: `${b}.type`, small: true, options: [['active', 'Active (DC)'], ['passive', 'Passive (PWM tone)']] })),
        field('Inverted', toggle({ path: `${b}.inverted` }))));
    const progs = relatedPrograms(ctx, {
      title: 'When it beeps',
      match: (t) => t.actions.some((a) => a.type === 'buzzer'),
      recipes: [{ label: 'Beep at launch', make: () => ({ group: 'Beeper', name: 'Beep at launch', event: { type: 'launch', params: {} }, actions: [{ type: 'buzzer', params: { pattern: 'short' } }, { type: 'wait', params: { ms: 300 } }, { type: 'buzzer', params: { pattern: 'off' } }] }) }],
    });
    root.append(h('div', { class: 'cols-2' }, hw, progs));
    ctx.on('status', (s) => text(state, s.buzzer && s.buzzer !== 'off' ? `now: ${s.buzzer}` : ''));
  },
};
