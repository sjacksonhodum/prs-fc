// "Request a board" dialog: opens a pre-filled GitHub issue, or sends the
// request to the stats server for people without a GitHub account.
import { h } from './dom.js';
import { toast } from './toast.js';
import { statsAvailable, sendBoardRequest, track } from '../core/stats.js';

export const REPO = 'https://github.com/sjacksonhodum/prs-fc';
const MCUS = ['STM32H743', 'STM32H723 / H725', 'STM32H750', 'STM32F722 / F745', 'STM32F405 / F411', 'AT32F435', 'Other / not sure'];

export function openBoardRequest() {
  const inp = (attrs) => h('input', { class: 'input', type: 'text', ...attrs });
  const board = inp({ placeholder: 'e.g. SpeedyBee F405 V4', maxlength: 80 });
  const mcu = h('select', { class: 'input select' }, MCUS.map((m) => h('option', { value: m }, m)));
  const target = inp({ placeholder: 'e.g. SPEEDYBEEF405V4 (optional)', maxlength: 60 });
  const link = inp({ placeholder: 'Product page (optional)', maxlength: 200 });
  const notes = h('textarea', { class: 'input', rows: 3, maxlength: 1000, placeholder: 'What would you fly it in? Anything special about it? (optional)' });
  const tester = h('input', { type: 'checkbox' });
  const row = (label, el) => h('label', { class: 'stack', style: { gap: '4px', marginTop: '10px' } }, h('span', { class: 'small dim' }, label), el);

  const data = () => ({
    board: board.value.trim(), mcu: mcu.value, target: target.value.trim(),
    link: link.value.trim(), notes: notes.value.trim(), tester: tester.checked,
  });
  const valid = () => {
    if (data().board) return true;
    board.focus();
    toast('Enter the board name', 'error');
    return false;
  };
  const close = () => overlay.remove();

  const github = () => {
    if (!valid()) return;
    const d = data();
    const q = new URLSearchParams({
      template: 'board-request.yml', title: `Board request: ${d.board}`,
      board: d.board, mcu: d.mcu, target: d.target, link: d.link, notes: d.notes,
    });
    window.open(`${REPO}/issues/new?${q}`, '_blank', 'noopener');
    track('feature', 'board_request_github');
    close();
  };
  const send = async (e) => {
    if (!valid()) return;
    e.target.disabled = true;
    try {
      await sendBoardRequest(data());
      toast('Request sent. Thanks!', 'ok');
      close();
    } catch (err) {
      toast(`Could not send: ${err.message}. Try GitHub instead.`, 'error', 6000);
      e.target.disabled = false;
    }
  };

  const overlay = h('div', { class: 'modal-overlay', onclick: (e) => e.target === overlay && close() },
    h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', style: { width: 'min(520px, 94vw)' } },
      h('h3', 'Request a board'),
      h('p', 'PRS-FC runs on the Foxeer H743 today. Tell us which flight controller you would like next; requests decide which boards come first.'),
      row('Board name *', board),
      row('Processor (MCU)', mcu),
      row('Betaflight target', target),
      row('Link', link),
      row('Notes', notes),
      h('label', { class: 'row small', style: { marginTop: '10px' } }, tester, 'I can test a beta build on this board'),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: close }, 'Cancel'),
        statsAvailable() && h('button', { class: 'btn', onclick: send }, 'Send anonymously'),
        h('button', { class: 'btn btn-primary', onclick: github }, 'Open on GitHub'))));
  overlay.addEventListener('keydown', (e) => e.key === 'Escape' && close());
  document.body.append(overlay);
  board.focus();
}
