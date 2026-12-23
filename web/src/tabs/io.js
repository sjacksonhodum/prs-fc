import { h, text, fill } from '../ui/dom.js';
import { panel, field, number, select, toggle, segmented, button, pill } from '../ui/components.js';
import { pageHeader, onTelemetry } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { boardPads, padLabel, pinOptions, MAX_IO, BOARD_TARGETS } from '../shared/constants.js';

const FUNCS = [
  ['none', 'Unused'],
  ['output', 'GPIO output'],
  ['input', 'GPIO input'],
  ['servo', 'Servo'],
  ['leds', 'NeoPixel data'],
  ['dvr', 'DVR trigger'],
  ['beeper', 'Beeper'],
  ['rail', 'Power rail'],
  ['standby', 'Rail standby'],
  ['camera', 'Camera button'],
];
const PDB_PINS = { PB1: 'CH1', PC2: 'CH2', PE0: 'CH3', PB4: 'CH4', PB5: 'CH5', PB0: 'pyro (held low)' };
const NEEDS_TARGET = new Set(['servo', 'rail', 'standby']);

// Who uses a pin, across every config section.
function owners(c, pin) {
  const o = [];
  if (!pin) return o;
  // Power board on the ESC plug (firmware/src/pdb.h): its pins are fixed in the
  // firmware, which refuses any other use of them. M3 / PB0 is the pyro line, held low.
  if (c.power.pdb && PDB_PINS[pin]) return [{ kind: 'pdb', label: `Power board ${PDB_PINS[pin]}`, tab: 'power' }];
  for (const x of c.io.outputs) if (x.enabled && x.pin === pin) o.push({ kind: 'output', id: x.id, label: x.name, tab: 'io' });
  for (const x of c.io.inputs) if (x.enabled && x.pin === pin) o.push({ kind: 'input', id: x.id, label: x.name, tab: 'io' });
  for (const x of c.servos.outputs) if (x.enabled && x.pin === pin) o.push({ kind: 'servo', id: x.id, label: x.name, tab: 'servos' });
  for (const r of c.power.rails) {
    if (r.enabled && r.pin === pin) o.push({ kind: 'rail', id: r.id, label: `Rail: ${r.name}`, tab: 'power' });
    if (r.enabled && r.idleMode === 'standby' && r.standbyPin === pin) o.push({ kind: 'standby', id: r.id, label: `Standby: ${r.name}`, tab: 'power' });
  }
  if (c.leds.enabled && c.leds.pin === pin) o.push({ kind: 'leds', label: `NeoPixels (${c.leds.count})`, tab: 'leds' });
  if (c.recording.dvr.enabled && c.recording.dvr.pin === pin) o.push({ kind: 'dvr', label: 'DVR trigger', tab: 'camera' });
  if (c.beeper.enabled && c.beeper.pin === pin) o.push({ kind: 'beeper', label: 'Beeper', tab: 'system' });
  if (c.recording.method === 'gpio' && c.recording.pin === pin) o.push({ kind: 'camera', label: 'Camera button', tab: 'camera' });
  return o;
}

const nextId = (list) => { const used = new Set(list.map((x) => x.id)); let i = 1; while (used.has(i)) i++; return i; };

export default {
  id: 'io',
  title: 'Pin I/O',
  icon: 'pins',
  section: ['io'],
  mount(root, ctx) {
    const { fc } = ctx;
    const target = fc.config.board.target;
    const fixed = BOARD_TARGETS[target]?.fixed;
    root.append(pageHeader('Pin I/O', 'The one place pins are chosen. Every pad and spare pin, and what it does.'));

    // ---------------------------------------------------------------- pad table
    const tbody = h('tbody');
    function release(pin) {
      const c = fc.config;
      fc.set('io.outputs', c.io.outputs.filter((x) => !(x.enabled && x.pin === pin)));
      fc.set('io.inputs', c.io.inputs.filter((x) => !(x.enabled && x.pin === pin)));
      c.servos.outputs.forEach((x, i) => { if (x.enabled && x.pin === pin) fc.set(`servos.outputs.${i}.enabled`, false); });
      if (c.leds.pin === pin) fc.set('leds.enabled', false);
      if (c.recording.dvr.pin === pin) fc.set('recording.dvr.enabled', false);
      if (c.beeper.pin === pin) fc.set('beeper.enabled', false);
      c.power.rails.forEach((r, i) => {
        if (r.pin === pin) fc.set(`power.rails.${i}.pin`, '');
        if (r.standbyPin === pin) fc.set(`power.rails.${i}.standbyPin`, '');
      });
      if (c.recording.pin === pin) fc.set('recording.pin', '');
    }
    function defaultTarget(fn) {
      const c = fc.config;
      if (fn === 'servo') return (c.servos.outputs.find((x) => !x.pin) || c.servos.outputs.find((x) => !x.enabled))?.id ?? 'new';
      if (fn === 'rail') return (c.power.rails.find((r) => r.enabled && !r.pin) || c.power.rails[0])?.id;
      if (fn === 'standby') return (c.power.rails.find((r) => r.enabled && r.idleMode === 'standby' && !r.standbyPin) || c.power.rails[0])?.id;
      return null;
    }
    function assign(pin, fn, target = defaultTarget(fn)) {
      const c = fc.config;
      release(pin);
      switch (fn) {
        case 'rail': case 'standby': {
          const i = fc.config.power.rails.findIndex((r) => r.id === Number(target));
          if (i < 0) return toast('Create the rail on the Power tab first', 'warn');
          if (fn === 'rail') fc.set(`power.rails.${i}.pin`, pin);
          else { fc.set(`power.rails.${i}.standbyPin`, pin); fc.set(`power.rails.${i}.idleMode`, 'standby'); }
          break;
        }
        case 'camera': fc.set('recording.pin', pin); fc.set('recording.method', 'gpio'); break;
        case 'output': {
          if (c.io.outputs.length >= MAX_IO) return toast(`Maximum of ${MAX_IO} outputs`, 'warn');
          const id = nextId(c.io.outputs);
          fc.set('io.outputs', [...fc.config.io.outputs, { id, enabled: true, name: `Output ${id}`, pin, mode: 'switch', activeHigh: true, openDrain: false, boot: 'off', pulseMs: 500, duty: 50, freqHz: 1000 }]);
          break;
        }
        case 'input': {
          if (c.io.inputs.length >= MAX_IO) return toast(`Maximum of ${MAX_IO} inputs`, 'warn');
          const id = nextId(c.io.inputs);
          fc.set('io.inputs', [...fc.config.io.inputs, { id, enabled: true, name: `Input ${id}`, pin, pull: 'down', invert: false, stretchMs: 40 }]);
          break;
        }
        case 'servo': {
          const list = fc.config.servos.outputs;
          const i = target === 'new' ? -1 : list.findIndex((x) => x.id === Number(target));
          if (i >= 0) { fc.set(`servos.outputs.${i}.pin`, pin); fc.set(`servos.outputs.${i}.enabled`, true); }
          else if (list.length < 8) {
            const id = nextId(list);
            fc.set('servos.outputs', [...list, { id, enabled: true, name: `Servo ${id}`, pin, min: 1000, center: 1500, max: 2000, reverse: false, mode: 'rc', channel: 8 + id, event: 'apogee', before: 1000, after: 2000, axis: 'roll', gain: 2 }]);
          } else return toast('All 8 servo outputs are in use', 'warn');
          break;
        }
        case 'leds': fc.set('leds.pin', pin); fc.set('leds.enabled', true); break;
        case 'dvr': fc.set('recording.dvr.pin', pin); fc.set('recording.dvr.enabled', true); break;
        case 'beeper': fc.set('beeper.pin', pin); fc.set('beeper.enabled', true); break;
      }
      renderAll();
    }

    function renderPads() {
      const c = fc.config;
      const pads = boardPads(target);
      // custom boards: show every pin that something uses
      if (!pads.length) {
        const pins = new Set([...c.io.outputs, ...c.io.inputs, ...c.servos.outputs].map((x) => x.pin).filter(Boolean));
        [c.leds.pin, c.recording.dvr.pin, c.beeper.pin, ...c.power.rails.map((r) => r.pin)].filter(Boolean).forEach((p) => pins.add(p));
        pads.push(...[...pins].map((pin) => ({ pad: null, pin, timer: null })));
      }
      fill(tbody, pads.map((p) => {
        const own = owners(c, p.pin);
        const cur = own[0]?.kind || 'none';
        const timerOk = (f) => (f !== 'leds' && f !== 'servo') || p.timer || !fixed;
        let fnCtl;
        if (cur === 'pdb') {
          fnCtl = h('span', { class: 'muted small' }, 'Power board (fixed)');
        } else if (own.length > 1) {
          fnCtl = h('span', { class: 'row' }, select({ value: 'conflict', options: [['conflict', 'Conflict: pick one'], ...FUNCS.filter(([f]) => timerOk(f))], onChange: (v) => v !== 'conflict' && assign(p.pin, v) }));
        } else {
          const fnSel = select({ value: cur, options: FUNCS.filter(([f]) => timerOk(f)), onChange: (v) => assign(p.pin, v) });
          let tgt = null;
          if (NEEDS_TARGET.has(cur)) {
            const opts = cur === 'servo' ? c.servos.outputs.map((x) => [x.id, x.name]) : c.power.rails.filter((r) => r.enabled).map((r) => [r.id, r.name]);
            tgt = select({ value: own[0].id, options: opts, onChange: (v) => assign(p.pin, cur, v) });
          }
          fnCtl = h('span', { class: 'row', style: { flexWrap: 'nowrap' } }, fnSel, tgt);
        }
        return h('tr', { class: own.length > 1 && 'row-conflict' },
          h('td', { class: 'mono' }, p.pad ? h('b', p.pad) : h('span', { class: 'muted' }, 'GPIO')),
          h('td', { class: 'mono' }, p.pin),
          h('td', { class: 'mono small muted' }, p.timer || '—'),
          h('td', {}, fnCtl),
          h('td', {}, own.length ? own.map((o) => h('button', { type: 'button', class: 'link-btn', onclick: () => ctx.navigate(o.tab) }, o.label)) : h('span', { class: 'muted small' }, 'free')),
          h('td', { class: 'n' }, own.length > 1 ? pill(`${own.length} users`, 'err') : ''));
      }));
    }

    const padPanel = panel('Pads & pins', { cls: 'flush', sub: fixed ? 'Motor pads have timers: PWM, servo and NeoPixel capable' : 'Custom board: pins come from your settings' },
      h('table', { class: 'table' }, h('thead', h('tr', h('th', 'Pad'), h('th', 'Pin'), h('th', 'Timer'), h('th', 'Function'), h('th', 'Used by'), h('th', ''))), tbody));

    // ---------------------------------------------------------------- outputs
    const outCards = h('div', { class: 'cards' });
    const outLive = [];
    function renderOutputs() {
      outLive.length = 0;
      fill(outCards, fc.config.io.outputs.length ? fc.config.io.outputs.map((o, i) => {
        const base = `io.outputs.${i}`;
        const state = h('span', { class: 'row', style: { gap: '6px' } });
        outLive.push({ o, state });
        const modeBox = h('div', { class: 'fields fields-compact' });
        const renderMode = () => {
          const m = fc.get(`${base}.mode`);
          fill(modeBox,
            m === 'pulse' && field('Pulse', number({ path: `${base}.pulseMs`, min: 10, max: 60000, step: 10, unit: 'ms' })),
            m === 'pwm' && field('Duty', number({ path: `${base}.duty`, min: 0, max: 100, unit: '%' })),
            m === 'pwm' && field('Frequency', number({ path: `${base}.freqHz`, min: 1, max: 50000, unit: 'Hz' })));
        };
        renderMode();
        return h('div', { class: ['card', !o.enabled && 'disabled'] },
          h('div', { class: 'card-h' },
            toggle({ path: `${base}.enabled`, onChange: renderAll }),
            h('span', { class: 'mono muted' }, `O${o.id}`),
            h('input', { class: 'title-input', value: o.name, maxlength: 20, onchange: (e) => { fc.set(`${base}.name`, e.target.value); renderPads(); } }),
            state,
            h('div', { class: 'row', style: { gap: '2px' } }, ['on', 'off', 'pulse'].map((st) => button(st[0].toUpperCase() + st.slice(1), { small: true, variant: 'ghost', disabled: !o.enabled, onClick: () => fc.command('gpio', { id: o.id, state: st }) }))),
            button('', { icon: 'trash', small: true, variant: 'ghost', title: 'Remove', onClick: () => { fc.set('io.outputs', fc.config.io.outputs.filter((_, k) => k !== i)); renderAll(); } })),
          h('div', { class: 'card-b' },
            h('div', { class: 'fields fields-compact' },
              field('Pin', select({ path: `${base}.pin`, options: [['', 'Choose…'], ...pinOptions(target, o.pin)], onChange: renderPads })),
              field('Mode', segmented({ path: `${base}.mode`, small: true, options: [['switch', 'On / off'], ['pulse', 'Pulse'], ['pwm', 'PWM']], onChange: renderMode })),
              field('Polarity', h('span', { class: 'row' }, toggle({ path: `${base}.activeHigh`, label: 'Active high' }), toggle({ path: `${base}.openDrain`, label: 'Open-drain' })), { help: 'Open-drain only pulls low and floats otherwise. Use it for inputs that pull up to 5 V.' }),
              field('At power on', segmented({ path: `${base}.boot`, small: true, options: [['off', 'Off'], ['on', 'On']] }))),
            modeBox));
      }) : h('p', { class: 'small muted' }, 'No outputs. Set a pad to "GPIO output" above, or add one.'));
    }

    // ---------------------------------------------------------------- inputs
    const inCards = h('div', { class: 'cards' });
    const inLive = [];
    function renderInputs() {
      inLive.length = 0;
      fill(inCards, fc.config.io.inputs.length ? fc.config.io.inputs.map((inp, i) => {
        const base = `io.inputs.${i}`;
        const level = h('span', { class: 'level-badge' }, '—');
        const edges = h('span', { class: 'mono small muted' });
        const trace = h('canvas', { class: 'trace', width: 600, height: 40 });
        inLive.push({ inp, level, edges, trace, hist: [] });
        return h('div', { class: ['card', !inp.enabled && 'disabled'] },
          h('div', { class: 'card-h' },
            toggle({ path: `${base}.enabled`, onChange: renderAll }),
            h('span', { class: 'mono muted' }, `I${inp.id}`),
            h('input', { class: 'title-input', value: inp.name, maxlength: 20, onchange: (e) => { fc.set(`${base}.name`, e.target.value); renderPads(); } }),
            level, edges,
            button('Show on OSD', { small: true, variant: 'ghost', onClick: () => {
              fc.set('osd.debugInput.input', inp.id);
              toast(`DEBUGLEDINPUT now shows "${inp.name}". Add the element on the OSD tab.`, 'ok');
              ctx.navigate('osd');
            } }),
            button('', { icon: 'trash', small: true, variant: 'ghost', title: 'Remove', onClick: () => { fc.set('io.inputs', fc.config.io.inputs.filter((_, k) => k !== i)); renderAll(); } })),
          h('div', { class: 'card-b' },
            h('div', { class: 'trace-wrap' }, trace),
            h('div', { class: 'fields fields-compact' },
              field('Pin', select({ path: `${base}.pin`, options: [['', 'Choose…'], ...pinOptions(target, inp.pin)], onChange: renderPads })),
              field('Pull', segmented({ path: `${base}.pull`, small: true, options: [['none', 'None'], ['up', 'Up'], ['down', 'Down']] }), { help: 'For an LED that drives the line, use Down. For a switch to ground, use Up and invert.' }),
              field('Invert', toggle({ path: `${base}.invert` })),
              field('Pulse stretch', number({ path: `${base}.stretchMs`, min: 0, max: 1000, unit: 'ms' }), { help: 'A high blip stays visible for at least this long, so pulses shorter than one video frame still show on the OSD.' })),
            fc.sim && h('div', { class: 'row', style: { gap: '4px' } }, h('span', { class: 'small muted' }, 'Simulator:'),
              ['high', 'low', 'auto'].map((lv) => button(lv[0].toUpperCase() + lv.slice(1), { small: true, variant: 'ghost', onClick: () => fc.simControl('input', { id: inp.id, level: lv === 'auto' ? null : lv === 'high' ? 1 : 0 }) })))));
      }) : h('p', { class: 'small muted' }, 'No inputs. Set a pad to "GPIO input" above, or add one.'));
    }

    const addOut = button('Add', { icon: 'plus', small: true, onClick: () => {
      const list = fc.config.io.outputs;
      if (list.length >= MAX_IO) return toast(`Maximum of ${MAX_IO} outputs`, 'warn');
      const id = nextId(list);
      fc.set('io.outputs', [...list, { id, enabled: true, name: `Output ${id}`, pin: '', mode: 'switch', activeHigh: true, openDrain: false, boot: 'off', pulseMs: 500, duty: 50, freqHz: 1000 }]);
      renderAll();
    } });
    const addIn = button('Add', { icon: 'plus', small: true, onClick: () => {
      const list = fc.config.io.inputs;
      if (list.length >= MAX_IO) return toast(`Maximum of ${MAX_IO} inputs`, 'warn');
      const id = nextId(list);
      fc.set('io.inputs', [...list, { id, enabled: true, name: `Input ${id}`, pin: '', pull: 'down', invert: false, stretchMs: 40 }]);
      renderAll();
    } });

    root.append(h('div', { class: 'stack' },
      padPanel,
      h('div', { class: 'cols-2' },
        panel('Outputs', { actions: addOut, sub: `${fc.config.io.outputs.length} of ${MAX_IO}` }, outCards),
        panel('Inputs', { actions: addIn, sub: 'Sampled on edges, not polled' }, inCards))));

    function renderAll() {
      renderPads();
      renderOutputs();
      renderInputs();
    }
    renderAll();

    // live
    ctx.on('telemetry', (t) => {
      for (const x of inLive) {
        x.hist.push(!!(t.ioIn & (1 << (x.inp.id - 1))));
        if (x.hist.length > 180) x.hist.shift();
      }
    });
    let raf;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      for (const x of inLive) {
        const c = x.trace.getContext('2d');
        const W = x.trace.width;
        const H = x.trace.height;
        c.clearRect(0, 0, W, H);
        c.strokeStyle = '#2a3036';
        c.beginPath(); c.moveTo(0, H - 6.5); c.lineTo(W, H - 6.5); c.moveTo(0, 6.5); c.lineTo(W, 6.5); c.stroke();
        c.strokeStyle = x.inp.enabled ? '#00a888' : '#555';
        c.lineWidth = 2;
        c.beginPath();
        const n = x.hist.length;
        x.hist.forEach((v, k) => {
          const px = W - (n - k) * (W / 180);
          const py = v ? 7 : H - 7;
          if (k === 0) c.moveTo(px, py);
          else { c.lineTo(px, x.hist[k - 1] ? 7 : H - 7); c.lineTo(px, py); }
        });
        c.stroke();
      }
    };
    draw();
    ctx.onDestroy(() => cancelAnimationFrame(raf));

    onTelemetry(ctx, 30, (t) => {
      for (const x of inLive) {
        const hi = !!(t.ioIn & (1 << (x.inp.id - 1)));
        const s = x.inp.enabled ? (hi ? 'HIGH' : 'LOW') : 'OFF';
        if (x.level.textContent !== s) {
          x.level.textContent = s;
          x.level.className = `level-badge ${hi && x.inp.enabled ? 'level-high' : ''}`;
        }
        text(x.edges, fc.status?.ioEdges ? `${fc.status.ioEdges[x.inp.id - 1]} edges` : '');
      }
      for (const x of outLive) {
        const on = !!(t.ioOut & (1 << (x.o.id - 1)));
        const key = x.o.enabled ? (on ? 'on' : 'off') : 'x';
        if (x.state.dataset.k === key) continue;
        x.state.dataset.k = key;
        fill(x.state, h('span', { class: ['dot', key === 'on' ? 'dot-ok' : 'dot-off'] }), h('span', { class: 'small mono' }, key === 'x' ? 'disabled' : key.toUpperCase()));
      }
    });
    void padLabel;
  },
};
