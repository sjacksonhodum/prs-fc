import { h, text, fill } from '../ui/dom.js';
import { panel, field, number, select, toggle, button, metric, bar, dot } from '../ui/components.js';
import { pageHeader, onTelemetry } from '../ui/page.js';
import { relatedPrograms } from '../ui/programs.js';
import { LineChart } from '../ui/chart.js';
import { RF_MODES, FLAG } from '../shared/constants.js';


export default {
  id: 'receiver',
  title: 'Receiver',
  icon: 'receiver',
  group: 'Hardware',
  section: 'receiver',
  mount(root, ctx) {
    const { fc } = ctx;
    root.append(pageHeader('Receiver', 'ExpressLRS / CRSF.'));

    const map = fc.config.receiver.channelMap;
    const names = { A: 'Roll', E: 'Pitch', T: 'Throttle', R: 'Yaw' };
    const chEls = Array.from({ length: 16 }, (_, i) => {
      const val = h('span', { class: 'chan-val' }, '—');
      const b = bar(0.5, i < 4 ? 'neutral' : 'accent');
      const label = i < 4 ? names[map[i]] || `CH${i + 1}` : `AUX ${i - 3}`;
      return { val, b, el: h('div', { class: 'chan' }, h('span', { class: 'chan-name' }, label, h('span', { class: 'muted tiny' }, ` ${i + 1}`)), b, val) };
    });
    const chanPanel = panel('Channels', { sub: '1000–2000 µs' }, h('div', { class: 'channels' }, chEls.map((c) => c.el)));

    const m = { rssi: metric('RSSI', { unit: 'dBm' }), lq: metric('Link quality', { unit: '%' }), snr: metric('SNR', { unit: 'dB' }), mode: metric('Packet rate'), fs: metric('Failsafe') };
    const chartEl = h('div');
    const linkPanel = panel('Link', {}, h('div', { class: 'metrics' }, Object.values(m)), h('div', { style: { marginTop: '14px' } }, chartEl));
    const lqChart = new LineChart(chartEl, { series: [{ label: 'Link quality', slot: 2 }], unit: '%', windowMs: 30000, height: 120, decimals: 0, min: 0, max: 100, fixed: true });
    ctx.onDestroy(() => lqChart.destroy());

    const settings = panel('Settings', {},
      h('div', { class: 'fields' },
        field('Protocol', select({ path: 'receiver.protocol', options: [['crsf', 'CRSF (ExpressLRS, Crossfire)'], ['sbus', 'SBUS'], ['ghst', 'GHST']] })),
        field('Channel map', select({ path: 'receiver.channelMap', options: ['AETR', 'TAER', 'AERT', 'RETA'] })),
        field('Failsafe after', number({ path: 'receiver.failsafeMs', min: 100, max: 10000, step: 100, unit: 'ms' }), { help: 'How long without packets before the link is reported lost. Flight logic never depends on the link.' }),
        field('Telemetry to TX', toggle({ path: 'telemetry.crsf.enabled' }), { help: 'Frames and rates are set on the Telemetry tab.' })));

    // switch functions
    const armD = dot('off');
    const armPanel = panel('Arm switch', { sub: 'Kept out of the Programmer on purpose' },
      h('div', { class: 'fields' },
        field('Channel', h('span', { class: 'row' }, armD, select({ path: 'receiver.arm.channel', options: Array.from({ length: 12 }, (_, k) => [k + 5, `AUX ${k + 1} (ch ${k + 5})`]) }))),
        field('Armed between', h('div', { class: 'row' }, number({ path: 'receiver.arm.min', min: 900, max: 2100, step: 25 }), h('span', { class: 'muted' }, 'and'), number({ path: 'receiver.arm.max', min: 900, max: 2100, step: 25, unit: 'µs' })))));
    const swPrograms = relatedPrograms(ctx, {
      title: 'Switch programs',
      sub: 'What the other switches do',
      match: (t) => t.event.type === 'aux' || t.event.type === 'aux_off',
      recipes: [{ label: 'New switch program', make: () => ({ group: 'Switches', name: 'AUX5 high: log marker', event: { type: 'aux', params: { channel: 9, min: 1700, max: 2100 } }, actions: [{ type: 'log_marker', params: { text: 'SWITCH' } }] }) }],
    });
    root.append(h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, linkPanel, chanPanel), h('div', { class: 'stack' }, armPanel, swPrograms, settings)));

    ctx.on('telemetry', (t) => lqChart.push(t.t, [t.lq]));
    onTelemetry(ctx, 15, (t) => {
      chEls.forEach((c, i) => {
        const v = t.ch[i];
        c.b.set((v - 1000) / 1000);
        text(c.val, v);
      });
      m.rssi.set(t.rssi);
      m.lq.set(t.lq);
      m.snr.set(t.snr);
      m.mode.set(RF_MODES[t.rfMode] || '—');
      m.fs.set(t.flags & FLAG.FAILSAFE ? 'ACTIVE' : 'OK');
      { const a = fc.config.receiver.arm; const v = t.ch[a.channel - 1]; armD.className = `dot ${v >= a.min && v <= a.max ? 'dot-err' : 'dot-off'}`; }
    });
  },
};
