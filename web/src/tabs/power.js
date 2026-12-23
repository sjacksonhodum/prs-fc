import { h, text, fill } from '../ui/dom.js';
import { panel, field, number, select, toggle, textInput, button, metric, segmented, pill } from '../ui/components.js';
import { pageHeader, onTelemetry, railStateEl } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { pinRef } from '../ui/pinref.js';
import { BOARD_TARGETS, MAX_RAILS, FLAG } from '../shared/constants.js';
import { currentSeries } from '../ui/chart.js';

export default {
  id: 'power',
  title: 'Power',
  icon: 'power',
  group: 'Hardware',
  section: 'power',
  mount(root, ctx) {
    const { fc } = ctx;
    const pins = BOARD_TARGETS[fc.config.board.target].pins;

    const sysState = h('span', { class: 'pill' }, '—');
    // Foxeer firmware + rocket power board: five fixed channels on the ESC connector.
    const pdb = !!fc.config.power.pdb;
    root.append(pdb
      ? pageHeader('Power', 'Battery and the power board\'s five switched outputs (battery voltage, 1 A each). Names and settings are saved on the FC.', sysState)
      : pageHeader('Power', 'Battery and switched power rails.',
        sysState,
        button('Idle system', { onClick: () => fc.command('system_idle') }),
        button('Wake system', { onClick: () => fc.command('system_wake') })));

    // battery
    const m = {
      vbat: metric('Pack voltage', { unit: 'V' }), cell: metric('Per cell', { unit: 'V' }), cur: metric('Current', { unit: 'A' }),
      mah: metric('Consumed', { unit: 'mAh' }), left: metric('Remaining', { unit: '%' }), rt: metric('Runtime at this draw'),
    };
    const p = 'power';
    const battery = panel('Battery', {},
      h('div', { class: 'metrics', style: { marginBottom: '14px' } }, Object.values(m)),
      h('div', { class: 'fields' },
        field('Cells', select({ path: `${p}.cells`, options: [1, 2, 3, 4, 6].map((c) => [c, `${c}S`]) })),
        field('Chemistry', select({ path: `${p}.chemistry`, options: [['lipo', 'LiPo'], ['liion', 'Li-ion'], ['lihv', 'LiHV']] })),
        field('Capacity', number({ path: `${p}.capacityMah`, min: 50, max: 20000, step: 50, unit: 'mAh' })),
        field('Warning per cell', number({ path: `${p}.warnCell`, min: 2.8, max: 4.2, step: 0.05, unit: 'V' })),
        field('Critical per cell', number({ path: `${p}.critCell`, min: 2.8, max: 4.2, step: 0.05, unit: 'V' }), { help: 'Arming is blocked below critical.' }),
        field('Voltage scale', number({ path: `${p}.vbatScale`, min: 10, max: 255 })),
        field('Current sensor', toggle({ path: `${p}.currentSensor` })),
        field('Current scale', number({ path: `${p}.currentScale`, min: -10000, max: 10000 }))));

    // budget
    const budgetBar = h('div', { style: { display: 'flex', height: '10px', borderRadius: '5px', overflow: 'hidden', background: 'var(--bg-3)', gap: '2px' } });
    const budgetLegend = h('div', { class: 'stack', style: { gap: '4px', marginTop: '10px' } });
    const budgetTotals = h('dl', { class: 'kv', style: { marginTop: '12px' } });
    const renderBudget = () => {
      const rails = fc.config.power.rails.filter((r) => r.enabled);
      const base = 0.18;
      const active = base + rails.reduce((n, r) => n + r.nominalA, 0);
      const idle = base + rails.reduce((n, r) => n + (r.idleOnSystemIdle ? r.idleA : r.nominalA), 0);
      fill(budgetBar, 
        h('span', { style: { flex: base, background: 'var(--text-3)' }, title: `FC core ${base} A` }),
        ...rails.map((r, i) => h('span', { style: { flex: r.nominalA, background: currentSeries()[i] }, title: `${r.name} ${r.nominalA} A` })));
      fill(budgetLegend, 
        h('div', { class: 'row-between small' }, h('span', { class: 'row' }, h('span', { class: 'swatch', style: { background: 'var(--text-3)', height: '8px', width: '8px' } }), 'FC core'), h('span', { class: 'mono' }, `${base.toFixed(2)} A`)),
        ...rails.map((r, i) => h('div', { class: 'row-between small' }, h('span', { class: 'row' }, h('span', { class: 'swatch', style: { background: currentSeries()[i], height: '8px', width: '8px' } }), r.name), h('span', { class: 'mono' }, `${r.nominalA.toFixed(2)} A active · ${r.idleA.toFixed(2)} A idle`))));
      const cap = fc.config.power.capacityMah / 1000;
      const hrs = (a) => `${Math.floor(cap / a)} h ${Math.round(((cap / a) % 1) * 60)} min`;
      fill(budgetTotals, 
        h('dt', 'All rails active'), h('dd', `${active.toFixed(2)} A · ${hrs(active)}`),
        h('dt', 'System idle'), h('dd', `${idle.toFixed(2)} A · ${hrs(idle)}`));
    };
    renderBudget();
    const budget = panel('Power budget', { sub: 'From nominal draw per rail' }, budgetBar, budgetLegend, budgetTotals);

    // rails
    const railCards = h('div', { class: 'cards' });
    const liveEls = [];
    const renderRails = () => {
      liveEls.length = 0;
      fill(railCards, ...fc.config.power.rails.map((r, i) => railCard(r, i)));
      renderBudget();
    };
    function pdbCard(r, i) {
      const base = `power.rails.${i}`;
      const live = h('span');
      liveEls.push({ r, live });
      return h('div', { class: 'card' },
        h('div', { class: 'card-h' },
          h('span', { class: 'mono muted' }, `CH${r.id}`),
          h('input', { class: 'title-input', value: r.name, maxlength: 16, placeholder: `Unnamed (CH${r.id})`, onchange: (e) => fc.set(`${base}.name`, e.target.value) }),
          live,
          h('div', { class: 'row', style: { gap: '2px' } },
            ['on', 'off'].map((s) => button(s === 'on' ? 'On' : 'Off', { small: true, variant: 'ghost', onClick: async () => {
              const res = await fc.command('rail', { rail: r.id, state: s });
              if (res.ok === false) toast(res.msg, 'error');
            } })))),
        h('div', { class: 'card-b' },
          h('div', { class: 'fields' },
            field('Output', h('span', { class: 'mono small' }, `J${r.id}0 · FC ${r.pad || r.pin}`), { help: 'Fixed by the power board. Battery voltage on pin 1, up to 1 A.' }),
            field('Short label', textInput({ path: `${base}.short`, max: 4, upper: true, mono: true }), { help: `Up to 4 characters: event text ("DVR ON") and the radio's screen. Blank shows as CH${r.id}.` }),
            field('At power on', segmented({ path: `${base}.boot`, small: true, options: [['on', 'On'], ['off', 'Off']] })),
            field('On while recording', toggle({ path: `${base}.record` }), { help: 'Switches on when recording starts (arming, the Record command) and off when it stops. Use it for a DVR or cameras. If nothing records, the FC refuses Record and says why.' }))));
    }
    function railCard(r, i) {
      if (pdb) return pdbCard(r, i);
      const base = `power.rails.${i}`;
      const live = h('span');
      liveEls.push({ r, live });
      const pinCtl = pinRef(ctx, r.pin);
      const idleDetail = h('span', { class: 'row' });
      const renderIdle = () => {
        const mode = fc.get(`${base}.idleMode`);
        fill(idleDetail, 
          mode === 'pwm' && number({ path: `${base}.idleDuty`, min: 0, max: 100, unit: '% duty' }),
          mode === 'standby' && pinRef(ctx, fc.get(`${base}.standbyPin`), { empty: 'No standby pin' }));
      };
      renderIdle();
      const card = h('div', { class: ['card', !r.enabled && 'disabled'] },
        h('div', { class: 'card-h' },
          toggle({ path: `${base}.enabled`, onChange: () => renderRails() }),
          h('span', { class: 'mono muted' }, `R${r.id}`),
          h('input', { class: 'title-input', value: r.name, maxlength: 20, onchange: (e) => fc.set(`${base}.name`, e.target.value) }),
          live,
          h('div', { class: 'row', style: { gap: '2px' } },
            ['on', 'idle', 'off'].map((s) => button(s[0].toUpperCase() + s.slice(1), { small: true, variant: 'ghost', disabled: !r.enabled, onClick: async () => {
              await fc.command('rail', { rail: r.id, state: s });
            } }))),
          button('', { icon: 'trash', small: true, variant: 'ghost', title: 'Remove rail', onClick: () => {
            fc.set('power.rails', fc.config.power.rails.filter((_, k) => k !== i));
            renderRails();
          } })),
        h('div', { class: 'card-b' },
          h('div', { class: 'fields' },
            field('OSD label', textInput({ path: `${base}.short`, max: 4, upper: true, mono: true }), { help: 'Up to 4 characters, used by the OSD power elements.' }),
            field('Output pin', h('div', { class: 'row' }, pinCtl, select({ path: `${base}.mode`, options: [['switch', 'On / off switch'], ['pwm', 'PWM']] }), toggle({ path: `${base}.activeHigh`, label: 'Active high' }))),
            field('At power on', segmented({ path: `${base}.boot`, small: true, options: [['on', 'On'], ['idle', 'Idle'], ['off', 'Off']] })),
            field('When idle', h('div', { class: 'row' }, select({ path: `${base}.idleMode`, options: [['off', 'Switch off'], ['pwm', 'Reduce PWM duty'], ['standby', 'Assert standby pin'], ['on', 'Stay on']], onChange: renderIdle }), idleDetail)),
            field('Joins system idle', toggle({ path: `${base}.idleOnSystemIdle` }), { help: 'Goes idle when the whole system idles (trigger, switch or low battery).' }),
            field('Draw', h('div', { class: 'row' },
              number({ path: `${base}.nominalA`, min: 0, max: 10, step: 0.01, unit: 'A active', onChange: renderBudget }),
              number({ path: `${base}.idleA`, min: 0, max: 10, step: 0.01, unit: 'A idle', onChange: renderBudget }))))));
      return card;
    }
    renderRails();

    const railsPanel = panel(pdb ? 'Power board outputs' : 'Power rails', {
      sub: pdb ? 'CH1–CH5 · CH6 (pyro) is not used by this firmware' : `${fc.config.power.rails.length} of ${MAX_RAILS}`,
      actions: !pdb && button('Add rail', { icon: 'plus', small: true, onClick: () => {
        const rails = fc.config.power.rails;
        if (rails.length >= MAX_RAILS) return toast(`Maximum of ${MAX_RAILS} rails`, 'warn');
        const used = new Set(rails.map((r) => r.id));
        let id = 1;
        while (used.has(id)) id++;
        fc.set('power.rails', [...rails, { id, enabled: true, name: `Rail ${id}`, short: `R${id}`, pin: '', mode: 'switch', activeHigh: true, boot: 'off', idleMode: 'off', idleDuty: 0, standbyPin: '', nominalA: 0.1, idleA: 0, idleOnSystemIdle: true }].sort((a, b) => a.id - b.id));
        renderRails();
      } }),
    }, railCards);

    root.append(h('div', { class: 'cols-2' }, railsPanel, h('div', { class: 'stack' }, battery, !pdb && budget)));

    onTelemetry(ctx, 5, (t) => {
      const cells = fc.config.power.cells;
      m.vbat.set(t.vbat.toFixed(2));
      m.cell.set((t.vbat / cells).toFixed(2));
      m.cur.set(t.current.toFixed(2));
      m.mah.set(t.mah.toFixed(0));
      const soc = fc.status?.soc;
      m.left.set(soc != null ? Math.round(soc * 100) : Math.max(0, Math.round(100 - (100 * t.mah) / fc.config.power.capacityMah)));
      const remainAh = ((soc ?? 1) * fc.config.power.capacityMah) / 1000;
      const mins = t.current > 0.01 ? (remainAh / t.current) * 60 : null;
      m.rt.set(mins == null ? '—' : mins >= 60 ? `${Math.floor(mins / 60)}h ${String(Math.round(mins % 60)).padStart(2, '0')}m` : `${Math.round(mins)} min`);
      const idle = t.flags & FLAG.SYSTEM_IDLE;
      text(sysState, idle ? 'SYSTEM IDLE' : 'SYSTEM ACTIVE');
      sysState.className = `pill ${idle ? 'pill-warn' : 'pill-ok'}`;
      for (const { r, live } of liveEls) {
        const s = r.enabled ? t.rails[r.id - 1] : -1;
        if (live.dataset.s === String(s)) continue;
        live.dataset.s = s;
        fill(live, r.enabled ? railStateEl(s) : pill('Disabled'));
      }
    });
  },
};
