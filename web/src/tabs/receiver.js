import { h, text } from '../ui/dom.js';
import { panel, field, number, select, segmented, metric, bar, dot } from '../ui/components.js';
import { pageHeader, onTelemetry, notice } from '../ui/page.js';
import { relatedPrograms } from '../ui/programs.js';
import { LineChart } from '../ui/chart.js';
import { FLAG } from '../shared/constants.js';

const CHANNELS = [[0, 'None'], ...Array.from({ length: 12 }, (_, k) => [k + 5, `AUX ${k + 1} (ch ${k + 5})`])];

export default {
  id: 'receiver',
  title: 'Radio link',
  icon: 'receiver',
  group: 'Hardware',
  section: 'receiver',
  mount(root, ctx) {
    const { fc } = ctx;
    root.append(pageHeader('Radio link', 'Telemetry down and commands up: the PRS LoRa radio, or MAVLink for ExpressLRS and SiK radios.'));
    const mav = fc.config.receiver.protocol === 'mavlink';
    const linkUart = fc.config.ports.uarts.find((u) => u.function === 'lora' || u.function === 'mavlink');

    const linkSettings = panel('Link', {},
      h('div', { class: 'fields' },
        field('Radio', segmented({ path: 'receiver.protocol', options: [['lora', 'PRS LoRa'], ['mavlink', 'MAVLink']], onChange: (v) => {
          const i = fc.config.ports.uarts.findIndex((u) => u.function === 'lora' || u.function === 'mavlink');
          if (i >= 0) fc.set(`ports.uarts.${i}.function`, v);
          ctx.rerender();
        } }),
          { help: 'Also sets the link UART\'s function on Ports. Changes apply after the FC reboots.' }),
        field('UART', h('span', { class: 'small' }, fc.config.receiver.pads || (linkUart ? `UART${linkUart.id}` : 'none assigned'), ' ', h('a', { href: '#/hardware', class: 'small' }, 'Change on Ports'))),
        mav && field('Telemetry rate', number({ path: 'telemetry.mavlink.bytesPerSec', min: 50, max: 20000, step: 50, unit: 'B/s' }),
          { help: 'How much the FC sends. ELRS MAVLink mode carries about 2-6 kB/s depending on packet rate; SiK at 57600 air rate about 5 kB/s. The FC also slows down when the radio reports a full buffer.' })),
      mav
        ? h('div', { class: 'small dim', style: { marginTop: '10px' } },
          h('b', 'ExpressLRS: '), 'set the receiver\'s Serial Protocol to MAVLink and wire it to the link UART (460800 baud). On the ground, the TX module\'s USB or its backpack carries MAVLink: connect it in Ground station › Links › MAVLink, or use QGroundControl / Mission Planner. ',
          h('b', 'SiK / RFD900: '), 'set both radios to the same air rate and the FC side to 460800 baud, or change the FC\'s baud with the "linkbaud" CLI command.')
        : h('div', { class: 'small dim', style: { marginTop: '10px' } }, 'The Heltec V3 rocket radio, flashed and configured from the Firmware flasher. The ground radio plugs into this computer: Ground station › Links › LoRa radio.'));

    const m = { rssi: metric('RSSI', { unit: 'dBm' }), lq: metric('Ground heard', { unit: '%' }), snr: metric('SNR', { unit: 'dB' }), fs: metric('Failsafe') };
    const chartEl = h('div');
    const linkPanel = panel('Signal', {}, h('div', { class: 'metrics' }, Object.values(m)), h('div', { style: { marginTop: '14px' } }, chartEl));
    const lqChart = new LineChart(chartEl, { series: [{ label: 'Ground heard', slot: 2 }], unit: '%', windowMs: 30000, height: 120, decimals: 0, min: 0, max: 100, fixed: true });
    ctx.onDestroy(() => lqChart.destroy());

    const chEls = Array.from({ length: 16 }, (_, i) => {
      const val = h('span', { class: 'chan-val' }, '—');
      const b = bar(0.5, i < 4 ? 'neutral' : 'accent');
      return { val, b, el: h('div', { class: 'chan' }, h('span', { class: 'chan-name' }, i < 4 ? `CH${i + 1}` : `AUX ${i - 3}`, h('span', { class: 'muted tiny' }, ` ${i + 1}`)), b, val) };
    });
    const chanPanel = panel('RC channels', { sub: mav ? 'From ExpressLRS (RC_CHANNELS_OVERRIDE), 1000–2000 µs' : 'Not carried by the LoRa link' },
      mav ? h('div', { class: 'channels' }, chEls.map((c) => c.el)) : notice('Switches need a MAVLink radio that sends RC channels, such as ExpressLRS in MAVLink mode. With LoRa, arm and record from the ground station.', 'info'));

    const armD = dot('off');
    const switches = panel('Switches', { sub: 'Arm and find-me stay out of the Programmer on purpose' },
      h('div', { class: 'fields' },
        field('Arm switch', h('span', { class: 'row' }, armD, select({ path: 'receiver.arm.channel', options: CHANNELS })),
          { help: 'Arms on the switch\'s off-to-on edge, on the pad only, and only after the switch was seen off since power-up.' }),
        field('Find-me switch', select({ path: 'receiver.findMeChannel', options: CHANNELS }), { help: 'Turns the locator beeper on.' })));
    const swPrograms = relatedPrograms(ctx, {
      title: 'Switch programs',
      sub: 'What the other switches do',
      match: (t) => t.event.type === 'aux' || t.event.type === 'aux_off',
      recipes: [{ label: 'New switch program', make: () => ({ group: 'Switches', name: 'AUX5 high: log marker', event: { type: 'aux', params: { channel: 9, min: 1700, max: 2100 } }, actions: [{ type: 'log_marker', params: { text: 'SWITCH' } }] }) }],
    });

    root.append(h('div', { class: 'cols-2' },
      h('div', { class: 'stack' }, linkSettings, linkPanel),
      h('div', { class: 'stack' }, switches, chanPanel, swPrograms)));

    ctx.on('telemetry', (t) => lqChart.push(t.t, [t.lq]));
    onTelemetry(ctx, 15, (t) => {
      if (mav) chEls.forEach((c, i) => { c.b.set((t.ch[i] - 1000) / 1000); text(c.val, t.ch[i] || '—'); });
      m.rssi.set(t.rssi || '—');
      m.lq.set(t.lq);
      m.snr.set(mav ? '—' : t.snr);
      m.fs.set(t.flags & FLAG.FAILSAFE ? 'ACTIVE' : 'OK');
      const a = fc.config.receiver.arm;
      const v = a.channel ? t.ch[a.channel - 1] : 0;
      armD.className = `dot ${v >= a.min && v <= a.max ? 'dot-err' : 'dot-off'}`;
    });
  },
};
