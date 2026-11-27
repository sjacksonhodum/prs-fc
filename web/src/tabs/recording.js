import { h, text, fmt, fill } from '../ui/dom.js';
import { panel, field, number, select, toggle, button, segmented, textInput } from '../ui/components.js';
import { pageHeader, onTelemetry } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { FLAG, BOARD_TARGETS } from '../shared/constants.js';
import { pinRef } from '../ui/pinref.js';
import { relatedPrograms } from '../ui/programs.js';

export default {
  id: 'camera',
  title: 'Camera & VTX',
  icon: 'recording',
  group: 'Flight',
  section: ['recording', 'vtx'],
  mount(root, ctx) {
    const { fc } = ctx;
    const r = 'recording';
    const startBtn = button('Start recording', { variant: 'primary', icon: 'recording', onClick: async () => {
      const on = fc.telemetry?.flags & FLAG.RECORDING;
      const res = await fc.command('record', { state: on ? 'stop' : 'start' });
      if (!res.ok) toast(res.msg, 'error');
    } });
    root.append(pageHeader('Camera & VTX', null, startBtn));

    // live status
    const big = h('div', { class: 'metric-v', style: { fontSize: '34px' } }, '—');
    const sub = h('div', { class: 'small muted' });
    const tl = timeline();
    const live = panel('Status', {}, h('div', { class: 'row-between' }, h('div', {}, big, sub)), h('div', { style: { marginTop: '18px' } }, tl.el));

    // camera
    const pins = BOARD_TARGETS[fc.config.board.target].pins;
    const methodDetail = h('div', { class: 'fields' });
    const renderMethod = () => {
      const m = fc.get(`${r}.method`);
      fill(methodDetail, 
        m === 'rail' && field('Camera rail', select({ path: `${r}.railId`, options: fc.config.power.rails.filter((x) => x.enabled).map((x) => [x.id, x.name]) }), { help: 'The camera records whenever this rail is on (cameras set to auto-record on power).' }),
        m === 'gpio' && field('Control pin', pinRef(ctx, fc.config.recording.pin)),
        m === 'gpio' && field('Button press', number({ path: `${r}.pulseMs`, min: 50, max: 3000, step: 50, unit: 'ms' }), { help: 'Simulates pressing the record button (RunCam Split / Caddx style).' }),
        m === 'runcam' && field('UART', select({ path: `${r}.runcamUart`, options: [[0, 'Select…'], ...fc.config.ports.uarts.filter((u) => u.function === 'runcam').map((u) => [u.id, `UART${u.id}`])] }), { help: 'Assign a UART to "RunCam device protocol" in Ports first.' }));
    };
    renderMethod();
    const camera = panel('Camera control', {},
      h('div', { class: 'fields', style: { marginBottom: '10px' } },
        field('Method', select({ path: `${r}.method`, options: [['rail', 'Power rail'], ['gpio', 'GPIO button pulse'], ['runcam', 'RunCam UART protocol']], onChange: renderMethod }))),
      methodDetail);

    const isRec = (t) => t.group !== 'DVR' && (t.actions.some((a) => a.type === 'record') || ['record_start', 'record_stop', 'record_timeout', 'timeout_warning'].includes(t.event.type));
    const recAuto = relatedPrograms(ctx, {
      title: 'When recording starts and stops',
      match: isRec,
      recipes: [{ label: 'Start on launch instead', make: () => ({ group: 'Recording', name: 'Start recording at launch', event: { type: 'launch', params: {} }, actions: [{ type: 'record', params: { state: 'start' } }] }) }],
    });

    // timeout
    const to = `${r}.timeout`;
    const durInput = number({ path: `${to}.durationS`, min: 10, max: 7200, step: 10, unit: 's', onChange: () => renderDur() });
    const durLabel = h('span', { class: 'mono dim' });
    const renderDur = () => {
      text(durLabel, fmt.dur(fc.get(`${to}.durationS`) * 1000));
      tl.config(fc.config.recording.timeout);
    };
    const quick = h('div', { class: 'row', style: { gap: '4px' } }, [60, 180, 300, 600, 900].map((s) => button(`${s / 60} min`, { small: true, variant: 'ghost', onClick: () => {
      fc.set(`${to}.durationS`, s);
      durInput.querySelector('input').value = s;
      renderDur();
    } })));
    const timeout = panel('Recording timeout', {},
      h('div', { class: 'fields' },
        field('Timeout enabled', toggle({ path: `${to}.enabled`, onChange: () => renderDur() })),
        field('Stop after', h('div', { class: 'row' }, durInput, durLabel)),
        field('', quick),
        field('Start counting from', select({ path: `${to}.from`, options: [['record_start', 'Recording start'], ['arm', 'Arming'], ['launch', 'Launch']], onChange: () => renderDur() })),
        field('Warn before', number({ path: `${to}.warnS`, min: 0, max: 600, unit: 's', onChange: () => renderDur() }), { help: 'Raises the timeout_warning trigger event and flashes REC ENDING on the OSD.' }),
        field('At timeout', select({ path: `${to}.onTimeout`, options: [['stop', 'Stop recording'], ['notify', 'Only raise the event']] }))),
      h('div', { class: 'hr' }),
      h('div', { class: 'row-between' },
        h('span', { class: 'small muted' }, 'Need more? Programs can react to Recording timeout reached, Timeout warning and Recording stopped.'),
        button('Open Programmer', { small: true, onClick: () => ctx.navigate('programmer') })));
    renderDur();

    const dv = 'recording.dvr';
    const dvrState = h('div', { class: 'row', style: { gap: '8px' } });
    const dvr = panel('DVR trigger', {
      sub: 'RunCam-style H/L record input',
      actions: h('div', { class: 'row', style: { gap: '2px' } },
        button('Toggle now', { small: true, variant: 'ghost', onClick: async () => { const r = await fc.command('dvr', { state: 'toggle' }); if (!r.ok) toast(r.msg, 'error'); } }),
        button('Mark recording', { small: true, variant: 'ghost', title: 'Fix the believed state without pulsing', onClick: async () => toast((await fc.command('dvr', { state: 'assume_on' })).msg, 'info') }),
        button('Mark stopped', { small: true, variant: 'ghost', title: 'Fix the believed state without pulsing', onClick: async () => toast((await fc.command('dvr', { state: 'assume_off' })).msg, 'info') })),
    },
    h('div', { class: 'dvr-diagram' }, dvrWave(fc.config.recording.dvr)),
    dvrState,
    h('div', { class: 'hr' }),
    h('div', { class: 'fields' },
      field('Enabled', toggle({ path: `${dv}.enabled` })),
      field('Pin', pinRef(ctx, fc.config.recording.dvr.pin), { help: 'Wire to the DVR remote / H-L input and share ground. Motor pads work well.' }),
      field('Drive', segmented({ path: `${dv}.drive`, small: true, options: [['open_drain', 'Open-drain'], ['push_pull', 'Push-pull low']] }), { help: 'Open-drain floats when idle and only ever pulls low (projectrocketship v1). Push-pull drives low, then returns to input (v2).' }),
      field('Press length', number({ path: `${dv}.pulseMs`, min: 50, max: 5000, step: 50, unit: 'ms' }), { help: 'How long the line is held low. 1000 ms is a reliable RunCam press.' }),
      field('Minimum gap', number({ path: `${dv}.minGapMs`, min: 100, max: 10000, step: 100, unit: 'ms' }), { help: 'Presses closer than this are queued, not dropped.' }),
      field('Log starts after DVR', number({ path: `${dv}.logLeadMs`, min: 0, max: 10000, step: 250, unit: 'ms' }), { help: 'When logging starts on recording, wait this long for the DVR to spin up (v2 used 3 s).' }),
      field('Status input', select({ path: `${dv}.statusInput`, options: [[0, 'None'], ...fc.config.io.inputs.map((i) => [i.id, i.name])] }), { help: 'Optional: wire the DVR REC LED to a GPIO input. The FC checks the DVR really toggled.' }),
      field('Auto resync', toggle({ path: `${dv}.autoResync` }), { help: 'If the status input disagrees, trust it and press again to match the recording state.' })));

    const vtx = panel('Video transmitter', {},
      h('div', { class: 'fields' },
        field('Control', select({ path: 'vtx.protocol', options: [['smartaudio', 'SmartAudio'], ['tramp', 'IRC Tramp'], ['msp', 'MSP (digital)'], ['none', 'None']] })),
        field('Band / channel', h('div', { class: 'row' },
          select({ path: 'vtx.band', options: [['A', 'A'], ['B', 'B'], ['E', 'E'], ['F', 'Fatshark'], ['R', 'Raceband']] }),
          select({ path: 'vtx.channel', options: [1, 2, 3, 4, 5, 6, 7, 8].map((c) => [c, `CH ${c}`]) }))),
        field('Power', select({ path: 'vtx.power', options: [[0, '25 mW'], [1, '200 mW'], [2, '500 mW'], [3, '800 mW']] }))));
    const dvrAuto = relatedPrograms(ctx, { title: 'DVR automation', match: (t) => t.actions.some((a) => a.type === 'dvr') || ['dvr_start', 'dvr_stop'].includes(t.event.type) });
    const vtxAuto = relatedPrograms(ctx, {
      title: 'VTX automation',
      match: (t) => t.actions.some((a) => a.type === 'vtx' || a.type === 'vtx_power'),
      recipes: [{ label: 'Pit mode when disarmed', make: () => ({ group: 'Power', name: 'VTX pit mode when disarmed', event: { type: 'disarm', params: {} }, actions: [{ type: 'vtx', params: { mode: 'pit' } }] }) }],
    });

    root.append(h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, live, timeout, dvr, dvrAuto), h('div', { class: 'stack' }, camera, recAuto, vtx, vtxAuto)));

    onTelemetry(ctx, 10, (t) => {
      const d = t.dvr ?? 0;
      const pend = fc.status?.dvrState?.pending;
      const k = `${d}-${pend}`;
      if (dvrState.dataset.k !== k) {
        dvrState.dataset.k = k;
        fill(dvrState,
          h('span', { class: ['dot', d & 1 ? 'dot-err rec-dot' : 'dot-off'] }),
          h('span', { class: 'small' }, d & 1 ? 'DVR recording (believed)' : 'DVR stopped (believed)'),
          !!(d & 2) && h('span', { class: 'pill pill-accent' }, 'LINE LOW'),
          pend != null && h('span', { class: 'pill' }, `queued: ${pend ? 'start' : 'stop'}`),
          !!(d & 4) && h('span', { class: 'pill pill-err' }, 'STATUS MISMATCH'));
      }
    });
    onTelemetry(ctx, 5, (t) => {
      const rec = t.flags & FLAG.RECORDING;
      text(big, rec ? fmt.dur(t.recElapsed) : 'Idle');
      big.style.color = rec ? 'var(--err)' : '';
      text(sub, rec ? (t.recRemain ? `Recording · stops in ${fmt.dur(t.recRemain)}${t.flags & FLAG.TIMEOUT_WARN ? ' · warning' : ''}` : 'Recording · no timeout running') : 'Camera is not recording');
      text(startBtn.querySelector('span:last-child'), rec ? 'Stop recording' : 'Start recording');
      tl.update(t);
    });
  },
};

// Horizontal timeline: start -> warning -> timeout, with live progress.
function timeline() {
  const barFill = h('div', { style: { position: 'absolute', left: 0, top: 0, bottom: 0, background: 'var(--accent)', borderRadius: '4px', width: '0%' } });
  const warn = h('div', { style: { position: 'absolute', top: '-4px', bottom: '-4px', width: '2px', background: 'var(--warn)' } });
  const track = h('div', { style: { position: 'relative', height: '8px', background: 'var(--bg-3)', borderRadius: '4px' } }, barFill, warn);
  const labels = h('div', { class: 'row-between tiny muted', style: { marginTop: '8px' } });
  const el = h('div', {}, track, labels);
  let cfg = null;
  return {
    el,
    config(c) {
      cfg = c;
      const frac = c.durationS ? Math.max(0, 1 - c.warnS / c.durationS) : 1;
      warn.style.left = `${frac * 100}%`;
      warn.hidden = !c.enabled || !c.warnS;
      const from = { record_start: 'Recording starts', arm: 'Armed', launch: 'Launch' }[c.from];
      fill(labels, h('span', from), c.enabled && c.warnS ? h('span', { style: { color: 'var(--warn)' } }, `Warning at ${fmt.dur((c.durationS - c.warnS) * 1000)}`) : h('span'), h('span', c.enabled ? `Stops at ${fmt.dur(c.durationS * 1000)}` : 'No timeout'));
    },
    update(t) {
      if (!cfg?.enabled) return (barFill.style.width = '0%');
      const total = t.recElapsed + t.recRemain;
      barFill.style.width = t.recRemain && total ? `${((cfg.durationS * 1000 - t.recRemain) / (cfg.durationS * 1000)) * 100}%` : '0%';
    },
  };
}

// Timing sketch of one record toggle: float, held low, float, minimum gap.
function dvrWave(d) {
  const W = 360;
  const total = d.pulseMs + d.minGapMs + 400;
  const x = (ms) => 10 + ((ms + 200) / total) * (W - 20);
  const svg = h('svg:svg', { viewBox: `0 0 ${W} 54`, width: '100%', height: 54, class: 'dvr-svg' },
    h('svg:path', { d: `M10 12 H${x(0)} V36 H${x(d.pulseMs)} V12 H${W - 10}`, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2 }),
    h('svg:line', { x1: x(0), x2: x(d.minGapMs), y1: 47, y2: 47, stroke: 'var(--line-2)', 'stroke-width': 1 }),
    h('svg:text', { x: 12, y: 9, fill: 'var(--text-3)', 'font-size': 9, 'font-family': 'var(--mono)' }, 'float'),
    h('svg:text', { x: x(0) + 4, y: 32, fill: 'var(--text-2)', 'font-size': 9, 'font-family': 'var(--mono)' }, `low ${d.pulseMs} ms`),
    h('svg:text', { x: x(0) + 4, y: 53, fill: 'var(--text-3)', 'font-size': 9, 'font-family': 'var(--mono)' }, `next press ≥ ${d.minGapMs} ms`));
  return svg;
}
