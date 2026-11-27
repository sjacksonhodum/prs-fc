// Inline list of the programs related to a feature, with on/off toggles.
// Behaviours like "start recording when armed" live in the Programmer; tabs
// show them here so they stay discoverable where you'd look for them.
import { h, fill, text } from './dom.js';
import { panel, toggle, button } from './components.js';
import { describeProgram } from '../tabs/programmer.js';

export const PROG_SEL_KEY = 'prs.prog.sel';

export function relatedPrograms(ctx, { title = 'Automation', sub, match, recipes = [] }) {
  const { fc } = ctx;
  const body = h('div', { class: 'related' });
  const render = () => {
    const list = fc.config.triggers.map((t, i) => [t, i]).filter(([t]) => match(t));
    fill(body,
      list.length ? list.map(([t, i]) => h('div', { class: ['related-row', !t.enabled && 'off'] },
        toggle({ path: `triggers.${i}.enabled`, onChange: render }),
        h('div', { class: 'related-text' }, h('div', { class: 'related-name' }, t.name), h('div', { class: 'related-sentence' }, describeProgram(t, fc.config))),
        button('Edit', { small: true, variant: 'ghost', onClick: () => { try { sessionStorage.setItem(PROG_SEL_KEY, String(t.id)); } catch {} ctx.navigate('programmer'); } })))
        : h('p', { class: 'small muted' }, 'No programs for this yet.'),
      recipes.length > 0 && h('div', { class: 'row', style: { gap: '4px', marginTop: '10px' } }, recipes.map((r) => button(r.label, { small: true, variant: 'ghost', icon: 'plus', onClick: () => {
        const id = Math.max(0, ...fc.config.triggers.map((t) => t.id)) + 1;
        fc.set('triggers', [...fc.config.triggers, { id, enabled: true, once: false, delayMs: 0, conditions: { phases: [], armed: 'any', all: [] }, ...r.make() }]);
        render();
      } }))));
  };
  render();
  ctx.on('config-reset', render);
  void text;
  return panel(title, { sub: sub || 'Programs. Edit them in the Programmer.' }, body);
}
