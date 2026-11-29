import { h, text, fill } from '../ui/dom.js';
import { panel, field, number, select, toggle, textInput, button, metric, bar, pill, segmented } from '../ui/components.js';
import { pageHeader, notice, onTelemetry } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { CRSF_FRAMES, RX_SENSORS, decodeCrsf, fromHex } from '../shared/crsf.js';
import { LORA_FIELDS, loraPacketSize, loraAirtimeMs, decodeLora } from '../shared/lora.js';
import { RF_MODES, FLAG } from '../shared/constants.js';
import { decodeCustom, FLIGHT_STATES, CRSF_CUSTOM } from '../shared/prs3.js';

const ago = (ms) => (ms == null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

export default {
  id: 'telemetry',
  title: 'Telemetry',
  icon: 'telemetry',
  group: 'Hardware',
  section: 'telemetry',
  mount(root, ctx) {
    const { fc } = ctx;
    root.append(pageHeader('Telemetry', 'Decoded from the bytes the flight computer actually sent.'));

    // ---------------------------------------------------------------- RC inputs
    const map = fc.config.receiver.channelMap;
    const names = { A: 'Roll', E: 'Pitch', T: 'Throttle', R: 'Yaw' };
    const sw = { [fc.config.receiver.arm.channel]: 'arm' };
    for (const t of fc.config.triggers) if (t.enabled && t.event.type === 'aux' && !sw[t.event.params.channel]) sw[t.event.params.channel] = t.name.replace(/^AUX\d+ high: /, '').toLowerCase().slice(0, 14);
    const chs = Array.from({ length: 16 }, (_, i) => {
      const v = h('span', { class: 'chan-val' }, '—');
      const b = bar(0.5, i < 4 ? 'neutral' : 'accent');
      const label = i < 4 ? names[map[i]] : sw[i + 1] ? `${sw[i + 1]}` : `AUX ${i - 3}`;
      return { v, b, el: h('div', { class: 'chan' }, h('span', { class: 'chan-name', title: `Channel ${i + 1}` }, label, h('span', { class: 'muted tiny' }, ` ${i + 1}`)), b, v) };
    });
    const link = { rssi: metric('RSSI', { unit: 'dBm' }), lq: metric('LQ', { unit: '%' }), snr: metric('SNR', { unit: 'dB' }), rate: metric('Packet rate') };
    const rcPanel = panel('RC inputs', { sub: 'From the receiver, 1000–2000 µs' },
      h('div', { class: 'metrics', style: { marginBottom: '14px' } }, Object.values(link)),
      h('div', { class: 'channels' }, chs.map((c) => c.el)));

    // ---------------------------------------------------------------- what the radio sees
    const sensorBody = h('tbody');
    const sensorsPanel = panel('What your radio receives', { cls: 'flush', sub: 'EdgeTX sensor names' },
      h('table', { class: 'table table-compact' },
        h('thead', h('tr', h('th', 'Sensor'), h('th', { class: 'n' }, 'Value'), h('th', 'Source'), h('th', { class: 'n' }, 'Updated'))), sensorBody));

    // ---------------------------------------------------------------- CRSF config + frames
    const c = 'telemetry.crsf';
    const frameRows = h('tbody');
    const budget = h('div', { class: 'small dim' });
    const crsfPanel = panel('ELRS / CRSF telemetry', { cls: 'flush' },
      h('div', { class: 'panel-b' },
        h('div', { class: 'fields' },
          field('Send telemetry', toggle({ path: `${c}.enabled` }), { help: 'Frames go to the receiver on the Serial RX UART, which relays them in its telemetry slots.' }),
          field('ELRS telemetry ratio', select({ path: `${c}.ratio`, options: [2, 4, 8, 16, 32, 64, 128].map((r) => [r, `1:${r}`]), onChange: renderBudget }), { help: 'Set this to match the ratio on your TX module (ELRS Lua). It only affects the estimates here.' })),
        h('div', { style: { marginTop: '12px' } }, budget)),
      h('table', { class: 'table table-compact' },
        h('thead', h('tr', h('th', ''), h('th', 'Frame'), h('th', { class: 'n' }, 'Rate'), h('th', { class: 'n' }, 'Sent'), h('th', 'Last bytes'))), frameRows));

    const frameEls = {};
    fill(frameRows, Object.entries(CRSF_FRAMES).map(([k, f]) => {
      const rate = h('td', { class: 'n mono' }, '—');
      const count = h('td', { class: 'n mono' }, '0');
      const hex = h('td', { class: 'mono tiny muted', style: { maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '');
      frameEls[k] = { rate, count, hex };
      return h('tr', {},
        h('td', {}, toggle({ path: `${c}.frames.${k}`, onChange: renderBudget })),
        h('td', {}, h('div', {}, `${f.label} `, h('span', { class: 'mono muted tiny' }, `0x${f.type.toString(16).padStart(2, '0')}`)), h('div', { class: 'tiny muted' }, f.desc)),
        rate, count, hex);
    }));

    function renderBudget() {
      const tc = fc.config.telemetry.crsf;
      const n = Object.values(tc.frames).filter(Boolean).length;
      const pkt = 250;
      const slot = pkt / tc.ratio;
      fill(budget, `At 250 Hz and 1:${tc.ratio}, about ${slot.toFixed(1)} telemetry slots per second are shared by ${n} frame${n === 1 ? '' : 's'}, so each sensor updates roughly every ${n ? ((n / slot) * 1000).toFixed(0) : '—'} ms.`,
        n && slot / n < 1 ? h('div', { style: { color: 'var(--warn)', marginTop: '4px' } }, 'Less than once a second per sensor. Lower the ratio or send fewer frames.') : null);
    }
    renderBudget();

    // ---------------------------------------------------------------- LoRa
    const l = 'telemetry.lora';
    const loraUart = fc.config.ports.uarts.find((u) => u.function === 'lora');
    const calc = { size: metric('Packet', { unit: 'bytes' }), air: metric('Time on air', { unit: 'ms' }), max: metric('Max rate', { unit: 'Hz' }), duty: metric('Duty cycle', { unit: '%' }) };
    const calcWarn = h('div');
    function renderCalc() {
      const lc = fc.config.telemetry.lora;
      const bytes = loraPacketSize(lc);
      const ms = loraAirtimeMs(lc, bytes);
      const duty = (ms * lc.rateHz) / 10;
      calc.size.set(bytes);
      calc.air.set(ms.toFixed(1));
      calc.max.set((1000 / ms).toFixed(1));
      calc.duty.set(duty.toFixed(1));
      const warns = [];
      if (duty >= 100) warns.push(['err', 'The packet takes longer than the interval. Lower the rate, the spreading factor, or the fields.']);
      else if (lc.freqMHz >= 863 && lc.freqMHz <= 870 && duty > 1) warns.push(['warn', 'EU 868 MHz allows 1% duty cycle on most sub-bands.']);
      fill(calcWarn, warns.map(([k, m]) => notice(m, k === 'err' ? 'err' : 'warn')));
    }
    const lastPkt = h('div', { class: 'mono tiny muted', style: { wordBreak: 'break-all', marginTop: '8px' } });
    const pktBody = h('tbody');
    const pktStats = h('span', { class: 'panel-sub' });
    const loraPanel = panel('LoRa downlink', { sub: 'To a ground receiver' },
      h('div', { class: 'fields' },
        field('Enabled', toggle({ path: `${l}.enabled` })),
        field('Frequency', number({ path: `${l}.freqMHz`, min: 137, max: 1020, step: 0.025, unit: 'MHz', onChange: renderCalc })),
        field('Spreading factor', segmented({ path: `${l}.sf`, small: true, options: [7, 8, 9, 10, 11, 12].map((x) => [x, `SF${x}`]), onChange: renderCalc }), { help: 'Higher SF reaches further but each packet takes longer.' }),
        field('Bandwidth', segmented({ path: `${l}.bwKHz`, small: true, options: [[62.5, '62.5'], [125, '125'], [250, '250'], [500, '500 kHz']], onChange: renderCalc })),
        field('Coding rate', segmented({ path: `${l}.cr`, small: true, options: [[5, '4/5'], [6, '4/6'], [7, '4/7'], [8, '4/8']], onChange: renderCalc })),
        field('TX power', number({ path: `${l}.powerDbm`, min: 2, max: 30, unit: 'dBm' })),
        field('Rate in flight', number({ path: `${l}.rateHz`, min: 0.1, max: 20, step: 0.1, unit: 'Hz', onChange: renderCalc })),
        field('Rate after landing', number({ path: `${l}.landedRateHz`, min: 0, max: 5, step: 0.05, unit: 'Hz' }), { help: 'Slow recovery beacon to save battery.' }),
        field('Callsign', textInput({ path: `${l}.callsign`, max: 10, upper: true, mono: true, placeholder: 'optional' }), { help: 'Sent in every packet when set.' }),
        field('Command key', number({ path: `${l}.key`, min: 0, max: 255 }), { help: 'A byte that must match on the ground station for uplink commands to be accepted, so a second rocket on the same frequency ignores yours. Not security.' }),
        field('Fields', h('div', { class: 'row', style: { gap: '4px' } }, LORA_FIELDS.filter((f) => !f.always).map((f) => {
          const on = () => fc.get(`${l}.fields.${f.key}`);
          const b = h('button', { type: 'button', class: ['chip-toggle', on() && 'on'], title: `${f.bytes} bytes` }, f.label);
          b.onclick = () => {
            fc.set(`${l}.fields.${f.key}`, !on());
            b.classList.toggle('on', on());
            renderCalc();
          };
          return b;
        })))),
      h('div', { class: 'hr' }),
      h('div', { class: 'metrics' }, Object.values(calc)),
      h('div', { style: { marginTop: '12px' } }, calcWarn));
    renderCalc();
    const loraLive = panel('Last LoRa packet', { cls: 'flush', actions: pktStats },
      h('table', { class: 'table table-compact' }, pktBody),
      h('div', { style: { padding: '0 14px 12px' } }, lastPkt));

    // ---------------------------------------------------------------- Foxeer firmware downlink
    // The Foxeer firmware runs its own ELRS schedule (firmware/src/link.cpp):
    // custom fast / status / event frames for the radio bridge plus standard
    // GPS, battery, flight mode and baro frames for the handset's own screen.
    const FOX_FRAMES = {
      fast: ['Rocket fast', 'Altitude, speed, IMU, attitude, battery (rktlnk bridge)'],
      status: ['Rocket status', 'GPS, maxima, link, health (rktlnk bridge)'],
      event: ['Rocket event', 'Launch, apogee, ACKs ... sent 3x (rktlnk bridge)'],
      gps: ['GPS', 'Standard CRSF: radio GPS / Sats / GSpd / Hdg / Alt sensors'],
      battery: ['Battery', 'Standard CRSF: RxBt / Curr / Capa / Bat%'],
      flightmode: ['Flight mode', 'Standard CRSF: FM sensor shows the flight state'],
      baro: ['Baro altitude', 'Standard CRSF: Alt sensor'],
      attitude: ['Attitude', 'Standard CRSF'],
      vario: ['Vario', 'Standard CRSF'],
    };
    const foxBody = h('tbody');
    const foxStats = h('span', { class: 'panel-sub' });
    const foxTitle = h('span', 'Radio downlink');
    const foxPanel = panel(foxTitle, { cls: 'flush', sub: 'What the Foxeer firmware sent to its radio', actions: foxStats },
      h('table', { class: 'table table-compact' },
        h('thead', h('tr', h('th', 'Frame'), h('th', { class: 'n' }, 'Rate'), h('th', { class: 'n' }, 'Sent'), h('th', { class: 'n' }, 'Last'), h('th', 'Last bytes'))), foxBody),
      h('p', { class: 'small muted', style: { padding: '10px 14px' } },
        'LoRa (default): the rocket radio reports how many bytes/s its settings carry and the FC sends exactly that, so the budget follows the radio settings. ELRS (LINK_MODE_CRSF in config.h): the budget is TELEMETRY_BYTES_PER_SEC, about 150 B/s at 250 Hz with Telem Ratio 1:2.'));

    // Decoded values from a Foxeer custom frame, as table rows.
    function customRows(hex, age) {
      const f = fromHex(hex);
      if (f[2] !== CRSF_CUSTOM) return [];
      const m = decodeCustom(f.subarray(3, f[1] + 1));
      const src = 'Rocket frame';
      if (m?.type === 'fast') return [['State', FLIGHT_STATES[m.state] || '?'], ['Alt', `${m.alt.toFixed(1)} m`], ['VSpd', `${m.vel.toFixed(1)} m/s`], ['Tilt', `${m.tilt.toFixed(1)} °`], ['Vbat', `${m.vbat.toFixed(2)} V`]].map(([n, v]) => ({ name: n, value: v, src, age }));
      if (m?.type === 'status') return [['GPS', `${m.lat.toFixed(6)}, ${m.lon.toFixed(6)}`], ['Sats', `${m.sats} (fix ${m.fixType})`], ['MaxAlt', `${m.maxAlt.toFixed(1)} m`], ['Pad', `${m.padDist} m @ ${m.padBearing}°`], ['Up LQ', `${m.lq} %`]].map(([n, v]) => ({ name: n, value: v, src, age }));
      if (m?.type === 'event') return [{ name: 'Event', value: m.text, src, age }];
      return [];
    }

    root.append(h('div', { class: 'stack' },
      h('div', { class: 'cols-2' }, rcPanel, sensorsPanel),
      fc.readOnly
        ? foxPanel
        : h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, crsfPanel), h('div', { class: 'stack' }, loraPanel, loraLive))));

    // ---------------------------------------------------------------- live
    onTelemetry(ctx, 15, (t) => {
      chs.forEach((c2, i) => {
        c2.b.set((t.ch[i] - 1000) / 1000);
        text(c2.v, t.ch[i]);
      });
      link.rssi.set(t.rssi);
      link.lq.set(t.lq);
      link.snr.set(t.snr);
      link.rate.set(t.flags & FLAG.FAILSAFE ? 'FAILSAFE' : RF_MODES[t.rfMode] || '—');
    });

    const poll = async () => {
      let d;
      try {
        d = await fc.downlink();
      } catch {
        return;
      }
      const t = fc.telemetry;
      const rows = [];
      if (fc.readOnly) {
        const frames = Object.entries(d.crsf.frames);
        const lora = d.crsf.mode === 'lora';
        const radioOk = d.crsf.radioAgeMs != null && d.crsf.radioAgeMs < 2000;
        fill(foxTitle, lora ? 'LoRa downlink' : 'ELRS downlink');
        fill(foxStats, lora
          ? `LoRa · rocket radio ${radioOk ? 'OK' : 'not heard'} · budget ${d.crsf.bytesPerSec ?? '?'} B/s · ${d.crsf.txFrames ?? 0} frames · ground ${d.crsf.linkUp ? 'heard' : 'not heard'}`
          : `${d.crsf.mode?.toUpperCase() || 'CRSF'} · budget ${d.crsf.bytesPerSec ?? '?'} B/s · ${d.crsf.txFrames ?? 0} frames · receiver ${d.crsf.linkUp ? 'linked' : 'not linked'}`);
        fill(foxBody, frames.length
          ? frames.map(([k, f]) => h('tr', { style: { opacity: f.ageMs > 3000 ? 0.45 : 1 } },
            h('td', {}, h('div', {}, FOX_FRAMES[k]?.[0] || k), h('div', { class: 'tiny muted' }, FOX_FRAMES[k]?.[1] || '')),
            h('td', { class: 'n mono' }, f.rateHz ? `${f.rateHz.toFixed(1)} Hz` : '—'),
            h('td', { class: 'n mono' }, f.count),
            h('td', { class: 'n small muted' }, ago(f.ageMs)),
            h('td', { class: 'mono tiny muted', title: f.hex, style: { maxWidth: '320px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, f.hex)))
          : h('tr', h('td', { colspan: 5, class: 'muted small', style: { padding: '12px 14px' } }, d.crsf.mode === 'lora' ? 'Nothing sent yet. Is the rocket Heltec powered and wired to the link UART (its pin 7 to the FC R pad, pin 6 to T)?' : 'Nothing sent yet. Is the ELRS receiver powered and wired to the receiver UART?')));
        for (const [k, f] of frames) {
          if (['fast', 'status', 'event'].includes(k)) { rows.push(...customRows(f.hex, f.ageMs)); continue; }
          const dec = decodeCrsf(fromHex(f.hex));
          for (const [name, value, unit] of dec.sensors) rows.push({ name, value: `${value}${unit ? ` ${unit}` : ''}`, src: FOX_FRAMES[k]?.[0] || k, age: f.ageMs, stale: f.ageMs > 3000 });
        }
      }
      for (const [k, f] of fc.readOnly ? [] : Object.entries(d.crsf.frames)) {
        const el = frameEls[k];
        if (el) {
          text(el.rate, `${f.rateHz.toFixed(1)} Hz`);
          text(el.count, f.count);
          text(el.hex, f.hex);
          el.hex.title = f.hex;
        }
        if (!fc.config.telemetry.crsf.frames[k] && f.ageMs > 3000) continue;
        const dec = decodeCrsf(fromHex(f.hex));
        for (const [name, value, unit] of dec.sensors) rows.push({ name, value: `${value}${unit ? ` ${unit}` : ''}`, src: `${CRSF_FRAMES[k].label}${dec.crcOk ? '' : ' (CRC!)'}`, age: f.ageMs, stale: f.ageMs > 3000 });
      }
      if (t) for (const [name, unit, fn] of RX_SENSORS) rows.push({ name, value: `${fn(t)} ${unit}`, src: 'Receiver link', age: 0 });
      fill(sensorBody, rows.length
        ? rows.map((r) => h('tr', { style: { opacity: r.stale ? 0.45 : 1 } }, h('td', { class: 'mono' }, r.name), h('td', { class: 'n mono' }, r.value), h('td', { class: 'small dim' }, r.src), h('td', { class: 'n small muted' }, r.age ? ago(r.age) : 'live')))
        : h('tr', h('td', { colspan: 4, class: 'muted small' }, d.crsf.enabled ? 'Nothing sent yet. Is the receiver link up?' : 'CRSF telemetry is off.')));
      for (const k of Object.keys(frameEls)) if (!d.crsf.frames[k]) { text(frameEls[k].rate, '—'); }

      const lo = d.lora;
      fill(pktStats, lo.count ? `${lo.count} sent · ${lo.rateHz.toFixed(1)} Hz · ${ago(lo.ageMs)} ago` : lo.enabled ? (loraUart ? 'Waiting' : 'No UART') : 'Disabled');
      if (lo.hex) {
        const dec = decodeLora(fromHex(lo.hex));
        fill(pktBody, dec.values.map(([k, v, u]) => h('tr', {}, h('td', { class: 'small dim' }, k), h('td', { class: 'n mono' }, `${v}${u ? ` ${u}` : ''}`))),
          h('tr', {}, h('td', { class: 'small dim' }, 'CRC'), h('td', { class: 'n' }, dec.crcOk ? pill('OK', 'ok') : pill('BAD', 'err'))));
        text(lastPkt, `${lo.bytes} bytes · ${lo.airtimeMs.toFixed(1)} ms on air · ${lo.hex}`);
      } else {
        fill(pktBody, h('tr', h('td', { class: 'muted small', style: { padding: '12px 14px' } }, 'No packet sent yet.')));
      }
    };
    poll();
    ctx.every(400, poll);
  },
};
