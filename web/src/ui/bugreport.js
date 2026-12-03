// "Report a bug": opens a pre-filled GitHub issue (bug-report.yml).
import { h } from './dom.js';
import { toast } from './toast.js';
import { diagnostics } from '../core/diagnostics.js';
import { REPO } from './boardrequest.js';
import { fc } from '../core/fc.js';

const AREAS = ['Configurator', 'Flight computer firmware', 'LoRa radios', 'Firmware flasher', 'Ground station', 'Logs', 'OSD', 'Other'];

export function openBugReport() {
  const title = h('input', { class: 'input', type: 'text', maxlength: 120, placeholder: 'Short summary, e.g. "Log download stops at 40%"' });
  const area = h('select', { class: 'input select' }, AREAS.map((a) => h('option', { value: a }, a)));
  const what = h('textarea', { class: 'input', rows: 4, placeholder: 'What happened, and what did you expect?' });
  const steps = h('textarea', { class: 'input', rows: 3, placeholder: '1. Connect the FC\n2. Open Logs\n3. …' });
  const diag = h('textarea', { class: 'input mono', rows: 6, readonly: true }, diagnostics());
  diag.value = diagnostics();
  const row = (label, el) => h('label', { class: 'stack', style: { gap: '4px', marginTop: '10px' } }, h('span', { class: 'small dim' }, label), el);
  const close = () => overlay.remove();

  const open = () => {
    if (!title.value.trim()) { title.focus(); return toast('Add a short summary', 'error'); }
    const q = new URLSearchParams({
      template: 'bug-report.yml', title: `[Bug] ${title.value.trim()}`,
      area: area.value, what: what.value.trim(), steps: steps.value.trim(),
      versions: diag.value,
    });
    window.open(`${REPO}/issues/new?${q}`, '_blank', 'noopener');
    close();
  };

  const overlay = h('div', { class: 'modal-overlay', onclick: (e) => e.target === overlay && close() },
    h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', style: { width: 'min(600px, 94vw)' } },
      h('h3', 'Report a bug'),
      h('p', 'Opens a GitHub issue with the details below filled in. Attach a log or screenshot there if it helps.'),
      row('Summary *', title), row('Where', area), row('What happened', what), row('Steps to reproduce', steps),
      row('Diagnostics (included automatically)', diag),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => { navigator.clipboard.writeText(diag.value).then(() => toast('Diagnostics copied', 'ok')); } }, 'Copy diagnostics'),
        h('button', { class: 'btn', onclick: close }, 'Cancel'),
        h('button', { class: 'btn btn-primary', onclick: open }, 'Open on GitHub'))));
  overlay.addEventListener('keydown', (e) => e.key === 'Escape' && close());
  document.body.append(overlay);
  if (fc.connected) area.value = 'Flight computer firmware';
  title.focus();
}
