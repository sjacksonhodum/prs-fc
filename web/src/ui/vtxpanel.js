// Camera & VTX: SmartAudio control and the VTX table editor.
import { h, text, fill } from './dom.js';
import { panel, field, select, toggle, button } from './components.js';
import { toast } from './toast.js';
import { FACTORY_BANDS, POWER_PRESETS, defaultTable, parseBetaflightVtxTable, toBetaflightVtxTable } from '../shared/vtxtable.js';

const table = (fc) => fc.config.vtx.table || defaultTable();

export function vtxPanel(ctx) {
  const { fc } = ctx;
  const t = table(fc);
  const band = t.bands.find((b) => b.letter === fc.config.vtx.band) || t.bands[0];
  const uart = fc.config.ports.uarts.find((u) => u.function === 'vtx_smartaudio');
  const status = h('span', { class: 'small muted' }, uart ? 'Waiting for the VTX…' : '');
  const pitBtn = button('Pit mode', { small: true, onClick: () => cmd('pit') });
  const runBtn = button('Run', { small: true, onClick: () => cmd('run') });
  async function cmd(mode) {
    const r = await fc.command('vtx', { mode });
    toast(r.msg || (r.ok ? 'OK' : 'Refused'), r.ok === false ? 'error' : 'ok');
  }
  ctx.on('status', (s) => {
    const v = s.vtx;
    if (!v || typeof v !== 'object') return;
    text(status, v.linked
      ? `SmartAudio ${['', '1.0', '2.0', '2.1'][v.version] || '?'} · ${v.freq} MHz · power ${v.power}${v.pit ? ' · pit mode' : ''}`
      : uart ? 'No answer from the VTX. Check the SmartAudio wire and that the VTX is powered.' : '');
  });
  return panel('Video transmitter', { actions: h('div', { class: 'row', style: { gap: '4px' } }, pitBtn, runBtn) },
    h('div', { class: 'fields' },
      field('Control', uart ? h('span', { class: 'small' }, `SmartAudio on UART${uart.id}`) : h('span', { class: 'small muted' }, 'Set a UART to "VTX SmartAudio" on Ports (one wire to the T pad)')),
      field('Enabled', toggle({ path: 'vtx.enabled' }), { help: 'Off: the FC leaves the VTX settings alone.' }),
      field('Band', select({ path: 'vtx.band', options: t.bands.map((b) => [b.letter, `${b.letter} · ${b.name}`]), onChange: () => ctx.rerender() })),
      field('Channel', select({ path: 'vtx.channel', options: band.freqs.map((f, i) => [i + 1, `CH ${i + 1} · ${f || '—'} MHz`]) })),
      field('Power', select({ path: 'vtx.power', options: t.powers.map((p, i) => [i, `${p.label} mW`]) }), { help: 'Pit mode is separate: the default programs put the VTX in pit mode at power-up and after landing, and run it when armed.' }),
      field('Now', status)));
}

export function vtxTablePanel(ctx) {
  const { fc } = ctx;
  const t = structuredClone(table(fc));
  const commit = () => { fc.set('vtx.table', structuredClone(t)); paint(); };
  const num = (v, on, w = '64px') => {
    const i = h('input', { class: 'input mono', type: 'number', value: v, style: { width: w, padding: '3px 5px' } });
    i.addEventListener('change', () => on(Number(i.value) || 0));
    return i;
  };
  const txt = (v, max, on, w) => {
    const i = h('input', { class: 'input mono', type: 'text', value: v, maxlength: max, style: { width: w, padding: '3px 5px' } });
    i.addEventListener('change', () => on(i.value.toUpperCase()));
    return i;
  };
  const bandsBody = h('tbody');
  const powersBody = h('tbody');
  function paint() {
    fill(bandsBody, t.bands.map((b, bi) => h('tr', {},
      h('td', {}, txt(b.name, 7, (v) => { b.name = v; commit(); }, '78px')),
      h('td', {}, txt(b.letter, 1, (v) => { b.letter = v.slice(0, 1); commit(); }, '32px')),
      ...b.freqs.map((f, fi) => h('td', {}, num(f, (v) => { b.freqs[fi] = v; commit(); }))),
      h('td', {}, button('', { small: true, variant: 'ghost', icon: 'trash', title: 'Remove band', onClick: () => { t.bands.splice(bi, 1); commit(); } })))));
    fill(powersBody, t.powers.map((p, pi) => h('tr', {},
      h('td', {}, txt(p.label, 4, (v) => { p.label = v; commit(); }, '64px')),
      h('td', {}, num(p.value, (v) => { p.value = v; commit(); })),
      h('td', {}, button('', { small: true, variant: 'ghost', icon: 'trash', title: 'Remove level', onClick: () => { t.powers.splice(pi, 1); commit(); } })))));
  }
  paint();

  const importDlg = () => {
    const ta = h('textarea', { class: 'input mono', rows: 10, placeholder: 'vtxtable bands 5\nvtxtable channels 8\nvtxtable band 1 BOSCAM_A A FACTORY 5865 5845 …\nvtxtable powervalues 14 20 26\nvtxtable powerlabels 25 100 400' });
    const close = () => overlay.remove();
    const overlay = h('div', { class: 'modal-overlay', onclick: (e) => e.target === overlay && close() },
      h('div', { class: 'modal', style: { width: 'min(620px, 94vw)' } },
        h('h3', 'Import a Betaflight VTX table'),
        h('p', 'Paste the vtxtable lines from Betaflight\'s CLI (diff all), or a table published by your VTX\'s maker.'),
        ta,
        h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: close }, 'Cancel'),
          h('button', { class: 'btn btn-primary', onclick: () => {
            try {
              const n = parseBetaflightVtxTable(ta.value);
              t.bands = n.bands;
              if (n.powers.length) t.powers = n.powers;
              commit();
              close();
              toast(`Imported ${n.bands.length} bands and ${n.powers.length} power levels`, 'ok');
            } catch (e) { toast(e.message, 'error', 6000); }
          } }, 'Import'))));
    document.body.append(overlay);
    ta.focus();
  };

  return panel('VTX table', { sub: 'Frequencies (MHz) and power levels', actions: h('div', { class: 'row', style: { gap: '4px' } },
    button('Import Betaflight', { small: true, onClick: importDlg }),
    button('Copy as Betaflight', { small: true, variant: 'ghost', onClick: () => navigator.clipboard.writeText(toBetaflightVtxTable(t)).then(() => toast('VTX table copied', 'ok')) })) },
    h('div', { style: { overflowX: 'auto' } },
      h('table', { class: 'table table-compact' },
        h('thead', h('tr', h('th', 'Band'), h('th', ''), ...[1, 2, 3, 4, 5, 6, 7, 8].map((c) => h('th', `CH${c}`)), h('th', ''))), bandsBody)),
    h('div', { class: 'row', style: { gap: '6px', margin: '8px 0 14px' } },
      button('Add band', { small: true, icon: 'plus', onClick: () => { if (t.bands.length < 6) { t.bands.push({ name: 'CUSTOM', letter: 'U', freqs: [0, 0, 0, 0, 0, 0, 0, 0] }); commit(); } else toast('Up to 6 bands', 'error'); } }),
      button('Standard bands', { small: true, variant: 'ghost', onClick: () => { t.bands = structuredClone(FACTORY_BANDS); commit(); } })),
    h('table', { class: 'table table-compact', style: { maxWidth: '320px' } },
      h('thead', h('tr', h('th', 'Label (mW)'), h('th', 'Value'), h('th', ''))), powersBody),
    h('div', { class: 'row', style: { gap: '6px', marginTop: '8px' } },
      button('Add level', { small: true, icon: 'plus', onClick: () => { if (t.powers.length < 8) { t.powers.push({ label: '', value: 0 }); commit(); } } }),
      ...Object.values(POWER_PRESETS).map((p) => button(p.label, { small: true, variant: 'ghost', onClick: () => { t.powers = structuredClone(p.powers); commit(); } }))),
    h('p', { class: 'tiny muted', style: { marginTop: '8px' } }, 'Values are what the VTX takes: SmartAudio 2.0 uses 0–3, SmartAudio 2.1 uses dBm. Check your VTX\'s manual or its Betaflight table.'));
}
