// Read-only pin display. Pins are chosen only on the Pin I/O tab.
import { h } from './dom.js';
import { boardPads, padLabel } from '../shared/constants.js';

export function pinRef(ctx, pin, { empty = 'Not assigned' } = {}) {
  const pad = boardPads(ctx.fc.config.board.target).find((p) => p.pin === pin);
  return h('span', { class: 'pinref' },
    pin ? h('span', { class: 'pinref-v mono' }, pad ? padLabel(pad) : pin) : h('span', { class: 'pinref-none' }, empty),
    h('button', { type: 'button', class: 'link-btn', onclick: (e) => { e.preventDefault(); ctx.navigate('io'); } }, pin ? 'Change in Pin I/O' : 'Assign in Pin I/O'));
}
