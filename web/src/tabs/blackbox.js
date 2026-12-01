import { h, text, fmt, fill, download } from '../ui/dom.js';
import { panel, field, number, select, toggle, button, metric, bar } from '../ui/components.js';
import { pageHeader, onTelemetry } from '../ui/page.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { logFieldsFor, recordSize, LOG_FIELD_GROUPS } from '../shared/logformat.js';
import { FLAG } from '../shared/constants.js';
import { OPEN_LATEST } from './logs.js';

const GROUP_LABEL = { attitude: 'Attitude quaternion', gyro: 'Gyro', acc: 'Accelerometer', baro: 'Baro & altitude', gps: 'GPS', power: 'Battery & current', rx: 'Link (RSSI / LQ)', rails: 'Power rail states' };

export default {
  id: 'blackbox',
  title: 'Logging setup',
  icon: 'blackbox',
  group: 'Data',
  section: 'blackbox',
  mount(root, ctx) {
    const { fc } = ctx;
    const b = 'blackbox';
    const logBtn = button('Start logging', { onClick: async () => {
      const on = fc.telemetry?.flags & FLAG.LOGGING;
      const r = await fc.command('log', { state: on ? 'stop' : 'start' });
      toast(r.msg, r.ok ? 'ok' : 'error');
    } });
    root.append(pageHeader('Logging', 'What the blackbox records and when.',
      logBtn,
      button('Open logs', { icon: 'logs', onClick: () => ctx.navigate('logs') })));

    const est = { size: metric('Bytes per sample'), pad: metric('On pad', { unit: 'KB/min' }), flight: metric('Boost & coast', { unit: 'KB/s' }), flightSize: metric('Typical flight', { unit: 'KB' }), fits: metric('Flights that fit') };
    const storageBar = bar(0, 'accent');
    const storageText = h('span', { class: 'small dim' });
    const renderEst = () => {
      const bb = fc.config.blackbox;
      const rs = recordSize(logFieldsFor(bb.fields));
      est.size.set(rs);
      est.pad.set(((rs * bb.ratePadHz * 60) / 1024).toFixed(0));
      est.flight.set(((rs * bb.rateFlightHz) / 1024).toFixed(1));
      // 2 min on the pad, 20 s boost/coast, 90 s descent, plus stop delay
      const bytes = rs * (bb.ratePadHz * 120 + bb.rateFlightHz * 20 + bb.rateDescentHz * (90 + bb.stopDelayS));
      est.flightSize.set((bytes / 1024).toFixed(0));
      const total = fc.telemetry?.logTotal || 16 * 1024 * 1024;
      est.fits.set(Math.floor(total / bytes));
    };

    const rates = [[1, '1 Hz'], [2, '2 Hz'], [5, '5 Hz'], [10, '10 Hz'], [20, '20 Hz'], [50, '50 Hz'], [100, '100 Hz'], [250, '250 Hz'], [500, '500 Hz'], [1000, '1 kHz (every IMU sample)']];

    // What's on the flight computer right now, with the way to look at it.
    // (This tab is the setup; logs are viewed in the Logs tab.)
    const onFc = h('div');
    const fcLogs = panel('Logs on the flight computer', { sub: 'View and download them in the Logs tab' }, onFc);
    async function renderFcLogs() {
      if (!fc.connected) return fill(onFc, h('p', { class: 'small muted' }, 'Connect the flight computer to see its logs.'));
      let res;
      try { res = await fc.listLogs(); } catch (e) { return fill(onFc, h('p', { class: 'small muted' }, e.message)); }
      const latest = res.logs[res.logs.length - 1];
      fill(onFc,
        h('div', { class: 'row-between', style: { marginBottom: '10px' } },
          h('span', latest ? `${res.logs.length} log${res.logs.length > 1 ? 's' : ''} · ${fmt.bytes(res.used)} recorded` : 'Nothing recorded yet'),
          h('span', { class: 'small dim' }, `${fmt.bytes(res.used)} of ${fmt.bytes(res.total)}`)),
        h('div', { class: 'row', style: { gap: '6px' } },
          button('View latest log', { variant: 'primary', small: true, icon: 'logs', disabled: !latest, onClick: () => { sessionStorage.setItem(OPEN_LATEST, '1'); ctx.navigate('logs'); } }),
          button('Download (.bin)', { small: true, icon: 'download', disabled: !latest, onClick: async () => {
            try {
              const bytes = await fc.readLog(latest.id, latest.size);
              download(`${fc.config.board.name || 'ROCKET'}-${latest.name}.bin`, bytes);
            } catch (e) { toast(`Download failed: ${e.message}`, 'error'); }
          } }),
          button('Refresh', { small: true, variant: 'ghost', onClick: renderFcLogs })),
        res.format === 'prs3-logrec64' && h('p', { class: 'small muted', style: { marginTop: '10px' } },
          'This firmware writes one continuous log: the pad at 10 Hz, every flight at 1 kHz (with 2 s from before launch), events and GPS. Recording video (REC) and logging are separate: logging always runs. Erase after downloading each flight.'));
    }
    renderFcLogs();
    ctx.on?.('connected', renderFcLogs);
    const settings = panel('Recording', {},
      h('div', { class: 'fields' },
        field('Blackbox enabled', toggle({ path: `${b}.enabled` })),
        field('Storage', select({ path: `${b}.device`, options: [['flash', 'Onboard SPI flash'], ['sdcard', 'SD card']] })),
        field('Start logging', select({ path: `${b}.startOn`, options: [['arm', 'When armed'], ['launch', 'At launch detection'], ['record', 'When camera recording starts'], ['manual', 'Manually only']] })),
        field('Pre-trigger buffer', number({ path: `${b}.preTriggerS`, min: 0, max: 10, unit: 's', onChange: renderEst }), { help: 'Keeps the last few seconds in RAM so a launch-triggered log still contains ignition.' }),
        field('Stop logging', select({ path: `${b}.stopOn`, options: [['landed', 'After landing'], ['disarm', 'When disarmed'], ['record', 'When camera recording stops'], ['manual', 'Manually only']] })),
        field('Stop delay', number({ path: `${b}.stopDelayS`, min: 0, max: 600, unit: 's', onChange: renderEst }), { help: 'Keep logging this long after landing.' }),
        field('When storage is full', select({ path: `${b}.whenFull`, options: [['stop', 'Stop logging'], ['overwrite', 'Overwrite oldest log']] }))));

    const ratePanel = panel('Sample rate by phase', {},
      h('div', { class: 'fields' },
        field('Pad & idle', select({ path: `${b}.ratePadHz`, options: rates, onChange: renderEst })),
        field('Boost, coast, apogee', select({ path: `${b}.rateFlightHz`, options: rates, onChange: renderEst })),
        field('Descent & landed', select({ path: `${b}.rateDescentHz`, options: rates, onChange: renderEst }))));

    const fieldsPanel = panel('Fields', { sub: 'Phase, flags and time are always logged' },
      h('div', { class: 'fields' }, LOG_FIELD_GROUPS.map((g) => field(GROUP_LABEL[g], toggle({ path: `${b}.fields.${g}`, onChange: renderEst })))));

    const estimate = panel('Estimate', {},
      h('div', { class: 'metrics' }, Object.values(est)),
      h('div', { class: 'hr' }),
      h('div', { class: 'row-between', style: { marginBottom: '6px' } }, h('span', { class: 'small' }, 'Storage used'), storageText),
      storageBar,
      h('div', { class: 'row', style: { marginTop: '12px' } },
        button('Erase all logs', { variant: 'danger', small: true, icon: 'trash', onClick: async () => {
          if (!(await confirmDialog({ title: 'Erase all logs?', body: 'Every log on the flight computer is deleted. Download anything you want to keep first.', confirm: 'Erase', danger: true, hold: 1000 }))) return;
          try {
            await fc.eraseLog(0xffff);
            toast('Logs erased', 'ok');
            setTimeout(renderFcLogs, 1500);
          } catch (e) {
            toast(e.message, 'error');
          }
        } })));
    renderEst();

    root.append(fcLogs, h('div', { class: 'cols-2', style: { marginTop: '12px' } }, h('div', { class: 'stack' }, settings, ratePanel), h('div', { class: 'stack' }, estimate, fieldsPanel)));

    onTelemetry(ctx, 2, (t) => {
      storageBar.set(t.logUsed / (t.logTotal || 1));
      text(storageText, `${fmt.bytes(t.logUsed)} of ${fmt.bytes(t.logTotal)}`);
      text(logBtn.querySelector('span:last-child'), t.flags & FLAG.LOGGING ? 'Stop logging' : 'Start logging');
    });
  },
};
