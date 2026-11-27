import { h, text } from '../ui/dom.js';
import { panel, field, select, button, segmented } from '../ui/components.js';
import { pageHeader, onTelemetry } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { LineChart } from '../ui/chart.js';
import { createAttitudeView } from '../ui/attitude3d.js';
import { qToEuler } from '../shared/quat.js';
import { tiltDeg } from '../shared/osd.js';

export default {
  id: 'imu',
  title: 'IMU',
  icon: 'imu',
  group: 'Sensors',
  mount(root, ctx) {
    const { fc } = ctx;
    let paused = false;
    const pauseBtn = button('Pause', { icon: 'stop', onClick: () => {
      paused = !paused;
      pauseBtn.querySelector('span:last-child').textContent = paused ? 'Resume' : 'Pause';
    } });
    root.append(pageHeader('IMU', 'Body +Z is the nose.',
      pauseBtn,
      button('Calibrate accelerometer', { onClick: async () => {
        const r = await fc.command('calibrate_acc');
        toast(r.msg, r.ok ? 'ok' : 'error');
      } })));

    const view = h('div', { class: 'attitude', style: { height: '420px' } });
    const hud = { r: h('b'), p: h('b'), y: h('b'), t: h('b') };
    view.append(h('div', { class: 'attitude-hud' }, h('span', 'Roll ', hud.r), h('span', 'Pitch ', hud.p), h('span', 'Heading ', hud.y), h('span', 'Tilt ', hud.t)));
    let att;
    let lastYaw = 0;
    const attPanel = panel('3D attitude', { cls: 'flush', actions: button('Reset heading', { small: true, variant: 'ghost', onClick: () => att?.resetYaw((lastYaw * Math.PI) / 180) }) }, view);

    const windows = [[5000, '5 s'], [10000, '10 s'], [30000, '30 s']];
    let win = 10000;
    const gyroEl = h('div');
    const accEl = h('div');
    const magEl = h('div');
    const axes = [{ label: 'X' }, { label: 'Y' }, { label: 'Z' }];
    const charts = [];
    const chartsPanel = panel('Sensors', {
      actions: segmented({ value: win, small: true, options: windows, onChange: (v) => { win = v; charts.forEach((c) => { c.o.windowMs = v; c.request(); }); } }),
    },
    h('div', { class: 'small dim', style: { marginBottom: '4px' } }, 'Gyroscope'), gyroEl,
    h('div', { class: 'small dim', style: { margin: '16px 0 4px' } }, 'Accelerometer'), accEl,
    fc.config.board.sensors.mag.type !== 'none' && h('div', { class: 'small dim', style: { margin: '16px 0 4px' } }, 'Magnetometer'),
    fc.config.board.sensors.mag.type !== 'none' && magEl);
    const gyro = new LineChart(gyroEl, { series: axes, unit: '°/s', windowMs: win, height: 170, decimals: 1, minSpan: 20 });
    const acc = new LineChart(accEl, { series: axes, unit: 'g', windowMs: win, height: 170, decimals: 3, minSpan: 0.5 });
    charts.push(gyro, acc);
    let mag = null;
    if (fc.config.board.sensors.mag.type !== 'none') {
      mag = new LineChart(magEl, { series: axes, unit: 'G', windowMs: win, height: 130, decimals: 3, minSpan: 0.2 });
      charts.push(mag);
    }
    ctx.onDestroy(() => charts.forEach((c) => c.destroy()));

    const s = 'board.sensors.imu';
    const settings = panel('IMU settings', {},
      h('div', { class: 'fields' },
        field('Chip', h('span', { class: 'mono' }, `${fc.config.board.sensors.imu.type} on ${fc.config.board.sensors.imu.bus}`)),
        field('Sample rate', select({ path: `${s}.rateHz`, options: [[500, '500 Hz'], [1000, '1 kHz'], [2000, '2 kHz'], [4000, '4 kHz']] })),
        field('Accelerometer range', select({ path: `${s}.accRange`, options: [[8, '±8 g'], [16, '±16 g']] })),
        field('Gyro range', select({ path: `${s}.gyroRange`, options: [[1000, '±1000 °/s'], [2000, '±2000 °/s']] })),
        field('Board orientation', h('span', { class: 'row' }, h('span', { class: 'mono dim' }, `R ${fc.config.board.orientation.roll}° P ${fc.config.board.orientation.pitch}° Y ${fc.config.board.orientation.yaw}°`), button('Edit', { small: true, variant: 'ghost', onClick: () => ctx.navigate('system') }))),
        field('Accelerometer trim', h('span', { class: 'mono dim' }, ['x', 'y', 'z'].map((k) => `${k} ${fc.config.board.accTrim[k].toFixed(3)}`).join('  ')))));

    root.append(h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, attPanel, settings), chartsPanel));

    requestAnimationFrame(() => {
      att = createAttitudeView(view, { height: 420 });
      ctx.onDestroy(() => att.dispose());
    });

    ctx.on('telemetry', (t) => {
      att?.setQuaternion(t.q);
      if (paused) return;
      gyro.push(t.t, t.gyro);
      acc.push(t.t, t.acc);
      mag?.push(t.t, t.mag);
    });
    onTelemetry(ctx, 8, (t) => {
      const e = qToEuler(t.q);
      lastYaw = e[2];
      text(hud.r, `${e[0].toFixed(1)}°`);
      text(hud.p, `${e[1].toFixed(1)}°`);
      text(hud.y, `${((e[2] + 360) % 360).toFixed(0)}°`);
      text(hud.t, `${tiltDeg(t.q).toFixed(1)}°`);
    });
  },
};
