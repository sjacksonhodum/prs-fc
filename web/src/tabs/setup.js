import { h, text, download, pickFile, fmt, fill } from '../ui/dom.js';
import { panel, button, metric, pill, field, textInput, number, segmented } from '../ui/components.js';
import { pageHeader, sensorState, sensorStateText, eventLog, onTelemetry } from '../ui/page.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { createAttitudeView } from '../ui/attitude3d.js';
import { SENSORS, FLAG, PHASES, PHASE_LABEL } from '../shared/constants.js';
import { qToEuler } from '../shared/quat.js';
import { tiltDeg } from '../shared/osd.js';

export default {
  id: 'setup',
  title: 'Board setup',
  icon: 'setup',
  group: 'Overview',
  mount(root, ctx) {
    const { fc } = ctx;

    root.append(pageHeader('Setup', null,
      button('Calibrate accelerometer', { onClick: async () => {
        const r = await fc.command('calibrate_acc');
        toast(r.msg, r.ok ? 'ok' : 'error');
        if (r.ok) await fc.reloadConfig().catch(() => {});
      } }),
      button('Backup', { icon: 'download', onClick: () => {
        download(`${fc.config.board.name}-${new Date().toISOString().slice(0, 10)}.prsconfig.json`, JSON.stringify({ format: 'prs-config', version: 1, fw: fc.info.fw, config: fc.remote }, null, 2), 'application/json');
      } }),
      button('Restore', { icon: 'upload', onClick: async () => {
        const f = await pickFile('.json');
        if (!f) return;
        try {
          const j = JSON.parse(await f.text());
          if (j.format !== 'prs-config') throw new Error('Not a PRS-FC backup file');
          if (!(await confirmDialog({ title: 'Restore backup?', body: `This replaces the configuration on the FC with the backup from firmware ${j.fw}.`, confirm: 'Restore' }))) return;
          await fc.importConfig(j.config);
          toast('Backup restored', 'ok');
        } catch (e) {
          toast(e.message, 'error');
        }
      } }),
      button('Reset to defaults', { variant: 'ghost', onClick: async () => {
        if (!(await confirmDialog({ title: 'Reset all settings?', body: 'Every setting returns to the firmware defaults and is saved immediately. Make a backup first if you need one.', confirm: 'Reset', danger: true }))) return;
        await fc.restoreDefaults();
        toast('Defaults restored', 'ok');
      } })));

    // attitude
    const view = h('div', { class: 'attitude', style: { height: '380px' } });
    const hud = {
      roll: h('b', '—'), pitch: h('b', '—'), yaw: h('b', '—'), tilt: h('b', '—'),
    };
    view.append(h('div', { class: 'attitude-hud' },
      h('span', 'Roll ', hud.roll), h('span', 'Pitch ', hud.pitch), h('span', 'Heading ', hud.yaw), h('span', 'Tilt ', hud.tilt)));
    let att;
    let lastEuler = [0, 0, 0];
    const attitudePanel = panel('Attitude', {
      sub: 'Nose = body +Z',
      cls: 'flush',
      actions: button('Reset view heading', { small: true, variant: 'ghost', onClick: () => att?.resetYaw((lastEuler[2] * Math.PI) / 180) }),
    }, view);

    // sensors
    const sensorEls = SENSORS.map((s) => {
      const state = h('span', { class: 'sensor-state' }, '—');
      const d = h('span', { class: 'dot' });
      const el = h('div', { class: 'sensor' }, d, h('span', { class: 'sensor-name' }, s.label), state);
      return { s, el, state, d };
    });
    const sensorsPanel = panel('Sensors', { sub: 'Same as the header flags' }, h('div', { class: 'sensor-list' }, sensorEls.map((x) => x.el)));

    // arming
    const armState = h('div', { class: 'metric-v', style: { fontSize: '20px' } }, '—');
    const phase = h('span', { class: 'dim' });
    const blockers = h('div', { class: 'blockers' });
    const armBtn = button('Arm', { variant: 'danger', onClick: () => doArm() });
    const disarmBtn = button('Disarm', { onClick: async () => {
      const r = await fc.command('disarm');
      toast(r.msg, r.ok ? 'ok' : 'error');
    } });
    async function doArm() {
      if (!(await confirmDialog({ title: 'Arm flight computer?', body: 'Pyro channels become live and launch detection starts. Only arm on the pad with the rocket pointed at the sky.', confirm: 'Arm', danger: true, hold: 900 }))) return;
      const r = await fc.command('arm');
      toast(r.msg, r.ok ? 'warn' : 'error');
    }
    const armPanel = panel('Arming', {},
      h('div', { class: 'row-between' }, h('div', {}, armState, phase), h('div', { class: 'row' }, armBtn, disarmBtn)),
      h('div', { class: 'hr' }),
      h('div', { class: 'small muted', style: { marginBottom: '6px' } }, 'Pre-arm checks'),
      blockers);

    // system
    const m = {
      uptime: metric('Uptime'), cpu: metric('CPU load', { unit: '%' }), vbat: metric('Battery', { unit: 'V' }),
      temp: metric('MCU temp', { unit: '°C' }), flash: metric('Log storage', { unit: 'used' }), loop: metric('Loop', { unit: 'Hz' }),
    };
    const info = fc.info;
    const sysPanel = panel('System', { sub: `${info.boardLabel || info.board} · ${info.mcu || ''}` },
      h('div', { class: 'metrics' }, Object.values(m)),
      h('dl', { class: 'kv', style: { marginTop: '12px' } },
        h('dt', 'Firmware'), h('dd', info.fw),
        h('dt', 'API'), h('dd', info.api),
        h('dt', 'Build'), h('dd', info.build),
        h('dt', 'Unique ID'), h('dd', info.uid)));

    const events = panel('Events', { cls: 'flush' }, eventLog(ctx));
    const board = panel('Craft & orientation', {},
      h('div', { class: 'fields' },
        field('Name', textInput({ path: 'board.name', max: 16, upper: true }), { help: 'Shown on the OSD and in log file names.' }),
        field('Units', segmented({ path: 'osd.units', small: true, options: [['metric', 'Metric'], ['imperial', 'Imperial']] })),
        field('Roll', number({ path: 'board.orientation.roll', min: -180, max: 180, unit: '°' })),
        field('Pitch', number({ path: 'board.orientation.pitch', min: -180, max: 180, unit: '°' })),
        field('Yaw', number({ path: 'board.orientation.yaw', min: -180, max: 180, unit: '°' }), { help: 'Rotate the board frame so the FC arrow maps to the rocket nose (+Z). The 3D model shows the result.' })));

    root.append(h('div', { class: 'cols-2' },
      h('div', { class: 'stack' }, attitudePanel, board, events),
      h('div', { class: 'stack' }, armPanel, sensorsPanel, sysPanel)));

    requestAnimationFrame(() => {
      att = createAttitudeView(view, { height: 380 });
      ctx.onDestroy(() => att.dispose());
      if (fc.telemetry) att.setQuaternion(fc.telemetry.q);
    });

    ctx.on('telemetry', (t) => att?.setQuaternion(t.q));

    onTelemetry(ctx, 8, (t) => {
      const e = qToEuler(t.q);
      lastEuler = e;
      text(hud.roll, `${e[0].toFixed(1)}°`);
      text(hud.pitch, `${e[1].toFixed(1)}°`);
      text(hud.yaw, `${((e[2] + 360) % 360).toFixed(0)}°`);
      text(hud.tilt, `${tiltDeg(t.q).toFixed(1)}°`);
      for (const x of sensorEls) {
        const st = sensorState(t, x.s.bit);
        x.el.className = `sensor ${st}`;
        x.d.className = `dot dot-${st === 'off' ? 'off' : st}`;
        text(x.state, sensorStateText(x.s.key, st));
      }
      const armed = t.flags & FLAG.ARMED;
      text(armState, armed ? 'ARMED' : 'Disarmed');
      armState.style.color = armed ? 'var(--err)' : '';
      text(phase, `Phase: ${PHASE_LABEL[PHASES[t.phase]]}`);
      armBtn.disabled = !!armed;
      disarmBtn.disabled = !armed;
      m.uptime.set(fmt.dur(t.t));
      m.cpu.set(t.cpu);
      m.vbat.set(t.vbat.toFixed(2));
      m.temp.set(t.mcuTemp.toFixed(0));
      m.flash.set(`${Math.round((100 * t.logUsed) / (t.logTotal || 1))}%`);
      m.loop.set(t.loopHz);
    });

    const renderBlockers = (s) => {
      const list = s?.armingBlockers || [];
      fill(blockers, ...(list.length ? list.map((b) => pill(b.replace(/_/g, ' '), 'err')) : [pill('ALL CHECKS PASS', 'ok')]));
    };
    ctx.on('status', renderBlockers);
    renderBlockers(fc.status);
  },
};
