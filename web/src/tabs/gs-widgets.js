// Ground-station widgets. Each one renders into a body element and listens to
// the ground hub (gs), so it works from USB, LoRa or MAVLink alike.
import { track } from '../core/stats.js';
import { h, text, fill, fmt, download } from '../ui/dom.js';
import { metric, button, select, toggle, bar } from '../ui/components.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { LineChart } from '../ui/chart.js';
import { createMap } from '../ui/map.js';
import { createAttitudeView } from '../ui/attitude3d.js';
import { eventLog } from '../ui/page.js';
import { PHASES, PHASE_LABEL, FLAG } from '../shared/constants.js';
import { GS_COMMANDS } from '../shared/lora.js';
import { mavCommand } from '../shared/mavrocket.js';
import { rangeWidget } from '../ui/rangewidget.js';
import { haversine, tiltDeg } from '../shared/osd.js';

const SRC = { usb: 'USB', lora: 'LoRa', mavlink: 'MAVLink' };
const PDB_KEY = 'prs.pdbRails';

// Direction the nose leans, 0 = north, 90 = east (body Z = nose, world ENU).
// Yaw comes from the gyros (no magnetometer), so it is relative to how the
// rocket sat when the FC calibrated and drifts slowly.
function noseAzimuthDeg([w, x, y, z]) {
  const e = 2 * (x * z + w * y);        // nose (0,0,1) rotated into the world: east
  const n = 2 * (y * z - w * x);        //                                       north
  return (Math.atan2(e, n) * 180 / Math.PI + 360) % 360;
}
const compass = (d) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(d / 45) % 8];
const ageText = (ms) => (ms === Infinity ? 'no data' : ms < 1500 ? 'live' : ms < 60000 ? `${(ms / 1000).toFixed(1)} s ago` : `${Math.round(ms / 60000)} min ago`);

// A metric that shows where its value came from and greys out when stale.
function liveMetric(label, field, format, unit, big) {
  const m = metric(label, { unit, big });
  const tag = h('span', { class: 'gs-src' });
  m.append(tag);
  m.paint = (gs) => {
    const v = gs.state[field];
    const age = gs.age(field);
    m.set(v == null ? '—' : format(v));
    m.classList.toggle('stale', age > 3000);
    text(tag, v == null ? '' : `${SRC[gs.src[field]] || ''} · ${ageText(age)}`);
  };
  return m;
}

export const WIDGETS = {
  hero: {
    title: 'Flight numbers', w: 12, h: 2, min: { w: 4, h: 2 },
    render(el, api) {
      const ms = [
        liveMetric('Altitude AGL', 'alt', (v) => v.toFixed(1), 'm', true),
        liveMetric('Vertical speed', 'vspeed', (v) => fmt.signed(v, 1), 'm/s', true),
        liveMetric('Max altitude', 'maxAlt', (v) => v.toFixed(1), 'm', true),
        liveMetric('Flight time', 'tFlight', (v) => (v ? fmt.dur(v) : '—'), '', true),
      ];
      el.append(h('div', { class: 'gs-hero' }, ms));
      api.onState((gs) => ms.forEach((m) => m.paint(gs)));
    },
  },

  phase: {
    title: 'Flight phase', w: 12, h: 1, min: { w: 4, h: 1 }, bare: true,
    render(el, api) {
      const steps = PHASES.map((p) => h('div', { class: 'phase-step' }, PHASE_LABEL[p]));
      el.append(h('div', { class: 'phase-track' }, steps));
      api.onState((gs) => {
        const ph = gs.state.phase ?? -1;
        steps.forEach((s, i) => (s.className = `phase-step${i < ph ? ' done' : i === ph ? ' current' : ''}`));
      });
    },
  },

  alt_chart: chartWidget('Altitude', 'alt', 'm', 0, { min: 0, minSpan: 10 }),
  vs_chart: chartWidget('Vertical speed', 'vspeed', 'm/s', 1, { minSpan: 4 }),
  acc_chart: {
    title: 'Acceleration', w: 7, h: 3, min: { w: 3, h: 2 },
    render(el, api) {
      const c = new LineChart(el, { series: [{ label: 'Acceleration', slot: 2 }], unit: 'g', windowMs: 120000, height: el.clientHeight - 30 || 120, decimals: 2, min: 0, minSpan: 2, capacity: 20000 });
      // USB or LoRa (fast frames carry acc): plot each new value once
      let seen = 0;
      api.onSample((s) => {
        if (!s.acc || api.gs.seen.acc === seen) return;
        seen = api.gs.seen.acc;
        c.push(performance.now(), [Math.hypot(...s.acc)]);
      });
      api.onResize(() => { c.wrap.style.height = `${Math.max(60, el.clientHeight - 30)}px`; });
      api.onDestroy(() => c.destroy());
    },
  },

  map: {
    title: 'Map', w: 7, h: 5, min: { w: 3, h: 3 }, flush: true,
    render(el, api) {
      const box = h('div', { class: 'map gs-fill' });
      el.append(box);
      const m = createMap(box, { zoom: 16 });
      if (api.gs.track.length) m.setTrack(api.gs.track);
      let last = 0;
      api.onState((gs) => {
        const s = gs.state;
        if (gs.home) m.setHome(gs.home.lat, gs.home.lon);
        if (s.lat == null) return;
        m.setCraft(s.lat, s.lon);
        if (performance.now() - last > 400) { m.addTrack(s.lat, s.lon); last = performance.now(); }
      });
      api.on('cleared', () => m.clearTrack());
      api.onResize(() => m.map.invalidateSize());
      api.onDestroy(() => m.destroy());
    },
  },

  gps: {
    title: 'GPS & recovery', w: 5, h: 3, min: { w: 3, h: 2 },
    render(el, api) {
      const coords = h('div', { class: 'gs-coords mono' }, '—');
      const sub = h('div', { class: 'small dim' });
      const dist = h('div', { class: 'gs-dist' });
      const copy = button('Copy', { small: true, variant: 'ghost', icon: 'copy', onClick: () => {
        const s = api.gs.state;
        if (s.lat == null) return;
        navigator.clipboard?.writeText(`${s.lat.toFixed(7)}, ${s.lon.toFixed(7)}`);
        toast('Coordinates copied', 'ok');
      } });
      const maps = h('a', { class: 'btn btn-sm btn-ghost', target: '_blank', rel: 'noopener' }, 'Open in maps');
      el.append(coords, sub, dist, h('div', { class: 'row', style: { gap: '4px', marginTop: '8px' } }, copy, maps));
      api.onState((gs) => {
        const s = gs.state;
        if (s.lat == null) { text(coords, 'No position yet'); text(sub, ''); return; }
        text(coords, `${s.lat.toFixed(6)}, ${s.lon.toFixed(6)}`);
        text(sub, `${s.sats ?? '—'} sats · ${SRC[gs.src.lat]} · ${ageText(gs.age('lat'))}`);
        maps.href = `https://maps.google.com/?q=${s.lat},${s.lon}`;
        if (gs.home) {
          const d = haversine(gs.home.lat, gs.home.lon, s.lat, s.lon);
          const y = Math.sin((s.lon - gs.home.lon) * Math.PI / 180) * Math.cos(s.lat * Math.PI / 180);
          const x = Math.cos(gs.home.lat * Math.PI / 180) * Math.sin(s.lat * Math.PI / 180) - Math.sin(gs.home.lat * Math.PI / 180) * Math.cos(s.lat * Math.PI / 180) * Math.cos((s.lon - gs.home.lon) * Math.PI / 180);
          const brg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
          const card = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(brg / 45) % 8];
          text(dist, `${d < 1000 ? `${d.toFixed(0)} m` : `${(d / 1000).toFixed(2)} km`} ${card} of the pad (${brg.toFixed(0)}°)`);
        }
      });
    },
  },

  attitude: {
    title: 'Attitude', w: 5, h: 4, min: { w: 3, h: 3 }, flush: true,
    render(el, api) {
      const box = h('div', { class: 'attitude gs-fill' });
      const hud = h('div', { class: 'attitude-hud' });
      box.append(hud);
      el.append(box);
      const v = createAttitudeView(box, { height: 200, grid: false });
      // USB, or LoRa (every fast frame has the AHRS quaternion, ~13 Hz in flight)
      api.onSample((s) => s.q && v.setQuaternion(s.q));
      api.onState((gs) => {
        const q = gs.state.q;
        if (!q) return;
        const tilt = tiltDeg(q);
        const az = noseAzimuthDeg(q);
        const src = gs.src.q === 'lora' ? ' · LoRa' : '';
        text(hud, `Tilt ${tilt.toFixed(0)}°${tilt > 5 ? ` · nose toward ${az.toFixed(0)}° ${compass(az)}` : ''}${src}`);
      });
      api.onDestroy(() => v.dispose());
    },
  },

  link: {
    title: 'Links', w: 5, h: 4, min: { w: 3, h: 3 },
    render(el, api) {
      const body = h('div', { class: 'gs-links' });
      el.append(body);
      const paint = () => {
        const { gs, fc } = api;
        const row = (kind, title, detail, actions) => {
          const up = gs.linkUp(kind);
          const age = kind === 'usb' ? (fc.connected ? 0 : Infinity) : gs.links[kind].lastAt ? performance.now() - gs.links[kind].lastAt : Infinity;
          const state = !up ? 'off' : age < 3000 ? 'ok' : 'warn';
          return h('div', { class: 'gs-link' },
            h('span', { class: ['dot', `dot-${state}`] }),
            h('div', { class: 'gs-link-t' }, h('b', title), h('span', { class: 'small muted' }, detail)),
            h('div', { class: 'row', style: { gap: '4px' } }, actions));
        };
        const L = gs.links.lora;
        const E = gs.links.mavlink;
        const baudSel = h('select', { class: 'input select', style: { width: 'auto', padding: '2px 6px' }, title: 'Baud rate: ELRS MAVLink mode 460800, SiK radios 57600' },
          [460800, 115200, 57600].map((b) => h('option', { value: b }, String(b))));
        fill(body,
          row('usb', 'USB', fc.connected ? `${fc.sim ? 'Simulator' : fc.transport?.label} · full telemetry` : 'Not connected', []),
          row('lora', 'LoRa radio', L.mode ? `${L.label} · ${gs.rate('lora').toFixed(1)} Hz · ${L.rssi != null ? `${L.rssi} dBm / ${L.snr} dB` : 'no RSSI'}${L.stat?.loss != null ? ` · ${L.stat.loss}% loss` : ''} · ${ageText(L.lastAt ? performance.now() - L.lastAt : Infinity)}${L.errors ? ` · ${L.errors} bad` : ''}` : 'PRS ground radio (Heltec V3): telemetry + commands',
            L.mode ? [button('Disconnect', { small: true, variant: 'ghost', onClick: () => gs.disconnect('lora') })]
              : [button('Connect', { small: true, onClick: () => gs.connectSerial('lora').catch((e) => e.name !== 'NotFoundError' && toast(e.message, 'error')) }),
                fc.sim && button('Simulate', { small: true, variant: 'ghost', onClick: () => simLora(api) })]),
          row('mavlink', 'MAVLink radio', E.mode ? `${E.label} · ${gs.rate('mavlink').toFixed(1)} msg/s${E.radio ? ` · ${E.radio.rssi} dBm` : ''} · ${ageText(E.lastAt ? performance.now() - E.lastAt : Infinity)}${E.log.length ? ` · ${E.log[E.log.length - 1]}` : ''}` : 'ExpressLRS in MAVLink mode, SiK / RFD900, or a serial adapter',
            E.mode ? [button('Disconnect', { small: true, variant: 'ghost', onClick: () => gs.disconnect('mavlink') })]
              : [baudSel, button('Connect', { small: true, onClick: () => gs.connectSerial('mavlink', Number(baudSel.value)).catch((e) => e.name !== 'NotFoundError' && toast(e.message, 'error')) }),
                fc.sim && button('Simulate', { small: true, variant: 'ghost', onClick: () => { try { gs.startSim('mavlink'); } catch (e) { toast(e.message, 'error'); } } })]),
          L.log.length > 0 && h('div', { class: 'tiny muted mono gs-log' }, `receiver: ${L.log[L.log.length - 1]}`));
      };
      paint();
      api.on('links', paint);
      api.on('tick', paint);
    },
  },

  // One place to arm, record and switch the power board, with the rocket's
  // answer shown right under each control. Works over USB and LoRa alike.
  control: {
    title: 'Rocket control', w: 5, h: 11, min: { w: 4, h: 7 },
    render(el, api) {
      const { gs, fc } = api;
      const pending = {};                       // control -> command log entry
      let recSince = null;
      let outKey = '';

      const statusPill = h('span', { class: 'ctl-pill' });
      const phaseEl = h('span', { class: 'ctl-phase' });
      const recPill = h('span', { class: 'ctl-pill ctl-rec' });
      const viaEl = h('div', { class: 'ctl-via' });

      const run = async (key, cmd, arg, label) => {
        try {
          pending[key] = await gs.send(cmd, arg, label);
        } catch (e) {
          pending[key] = { state: `refused: ${e.message}`, at: Date.now() };
        }
        paint();
      };
      const feedback = (key) => h('div', { class: 'ctl-fb', dataset: { key } });
      const paintFeedback = (node) => {
        const e = pending[node.dataset.key];
        if (!e) return fill(node);
        const age = Date.now() - e.at;
        const st = String(e.state || '');
        const done = st === 'ACK' || st === 'done' || st === 'pong';
        const refused = st.startsWith('refused');
        if ((done || refused) && age > 8000) { delete pending[node.dataset.key]; return fill(node); }
        node.className = ['ctl-fb', done && 'ok', refused && 'err'].filter(Boolean).join(' ');
        fill(node, done ? '✓ Confirmed by the rocket'
          : refused ? `✗ Refused: ${st.replace(/^refused:\s*/, '')}`
          : age > 6000 ? 'No answer yet. Out of range, or the radio is busy: it keeps retrying for a few seconds.'
          : 'Sending… waiting for the rocket to confirm');
      };

      // Arm: hold to arm, click to disarm
      const holdMs = 1000;
      const holdFill = h('span', { class: 'hold-fill' });
      const armBtn = h('button', { type: 'button', class: 'ctl-big ctl-arm' }, holdFill, h('span', { class: 'hold-label' }, 'Hold to arm'));
      let holdT = null, holdRaf = 0;
      const stopHold = () => { clearTimeout(holdT); cancelAnimationFrame(holdRaf); holdFill.style.width = '0'; armBtn.classList.remove('holding'); };
      armBtn.addEventListener('pointerdown', (e) => {
        if (armBtn.disabled) return;
        armBtn.setPointerCapture?.(e.pointerId);
        const t0 = performance.now();
        armBtn.classList.add('holding');
        const step = () => { holdFill.style.width = `${Math.min(100, ((performance.now() - t0) / holdMs) * 100)}%`; holdRaf = requestAnimationFrame(step); };
        step();
        holdT = setTimeout(() => { stopHold(); run('arm', 'arm', 0, 'Arm'); }, holdMs);
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => armBtn.addEventListener(ev, stopHold));
      armBtn.addEventListener('keydown', async (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          if (await confirmDialog({ title: 'Arm the rocket?', body: 'Launch ready: recording starts. The FC only accepts it on the pad.', confirm: 'Arm', danger: true })) run('arm', 'arm', 0, 'Arm');
        }
      });
      const disarmBtn = h('button', { type: 'button', class: 'ctl-big ctl-disarm', onclick: () => run('arm', 'disarm', 0, 'Disarm') }, 'Disarm');
      const armHint = h('div', { class: 'ctl-hint' });
      const armFb = feedback('arm');

      // Recording: one toggle
      const recBtn = h('button', { type: 'button', class: 'ctl-big ctl-recbtn', onclick: () => {
        const on = !!gs.state.recording;
        run('rec', on ? 'rec_stop' : 'rec_start', 0, on ? 'Stop recording' : 'Start recording');
      } });
      const recHint = h('div', { class: 'ctl-hint' });
      const recFb = feedback('rec');

      const outBox = h('div', { class: 'ctl-outputs' });
      el.append(
        h('div', { class: 'ctl-status' }, statusPill, phaseEl, recPill),
        viaEl,
        h('div', { class: 'ctl-row' },
          h('div', { class: 'ctl-block' }, h('div', { class: 'ctl-label' }, 'Launch ready'), armBtn, disarmBtn, armHint, armFb),
          h('div', { class: 'ctl-block' }, h('div', { class: 'ctl-label' }, 'Recording'), recBtn, recHint, recFb)),
        h('div', { class: 'ctl-label' }, 'Power outputs'),
        outBox);

      const outputsCfg = () => {
        let pdb = fc.config?.power?.pdb ? fc.config.power.rails : null;
        if (pdb) localStorage.setItem(PDB_KEY, JSON.stringify(pdb.map(({ id, name, short, record, boot }) => ({ id, name, short, record, boot }))));
        else pdb = JSON.parse(localStorage.getItem(PDB_KEY) || 'null');
        return pdb && pdb.map((r) => ({ ...r, name: r.name || `CH${r.id}` }));   // unnamed outputs show as CH1..CH5
      };

      function paint() {
        const s = gs.state;
        const u = gs.uplink();
        const heard = gs.age('phase') < 5000;
        const armed = !!s.armed;
        // status line
        statusPill.className = ['ctl-pill', !heard ? 'none' : armed ? 'armed' : 'safe'].join(' ');
        text(statusPill, !heard ? 'NO DATA' : armed ? 'ARMED' : 'SAFE');
        // SAFE pill already says it; phase 0 on this firmware = booting / calibrating
        text(phaseEl, !heard || s.phase == null ? 'Waiting for the rocket' : s.phase === 0 ? 'Calibrating: keep it still' : PHASE_LABEL[PHASES[s.phase]] || '');
        if (s.recording && !recSince) recSince = Date.now();
        if (!s.recording) recSince = null;
        recPill.className = ['ctl-pill', 'ctl-rec', s.recording ? 'on' : 'off'].join(' ');
        const secs = recSince ? Math.floor((Date.now() - recSince) / 1000) : 0;
        text(recPill, s.recording ? `● REC ${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}` : 'Not recording');
        const name = { usb: 'USB (instant)', lora: gs.links.lora.mode === 'sim' ? 'LoRa (simulated)' : 'LoRa: the rocket confirms each command', mavlink: 'MAVLink: the rocket confirms each command' }[u];
        viaEl.className = ['ctl-via', !u && 'warn'].filter(Boolean).join(' ');
        text(viaEl, u ? `Commands go over ${name}` : 'No link to send commands. Connect the FC by USB or the LoRa ground radio (Links widget).');

        // arm
        armBtn.hidden = armed;
        disarmBtn.hidden = !armed;
        armBtn.disabled = disarmBtn.disabled = !u;
        const onPad = s.phase === 1;
        text(armHint, armed ? 'Recording runs while armed. Disarm stops it (on the ground only).'
          : !heard ? 'Hold the button for 1 second.'
          : onPad ? 'Hold for 1 second. Starts recording; launch detection runs either way.'
          : s.phase === 0 ? 'Arming works once calibration finishes and it shows On pad.'
          : `Arming works on the pad only (now: ${PHASE_LABEL[PHASES[s.phase]] || '—'}).`);
        paintFeedback(armFb);

        // recording
        recBtn.disabled = !u;
        recBtn.classList.toggle('on', !!s.recording);
        text(recBtn, s.recording ? '■ Stop recording' : '● Start recording');
        const pdb = outputsCfg();
        const recNames = (pdb || []).filter((r) => r.record).map((r) => r.name);
        text(recHint, recNames.length ? `Turns on ${recNames.join(', ')} and the DJI air unit records.` : 'The DJI air unit records while this is on.');
        paintFeedback(recFb);

        // outputs
        const outs = s.outputs || (s.rails && gs.src.rails === 'usb' ? s.rails.slice(0, 5).map((v) => v === 2) : null);
        const key = JSON.stringify(pdb?.map((r) => [r.id, r.name, r.record, r.boot]));
        if (key !== outKey) {
          outKey = key;
          fill(outBox, !pdb ? h('div', { class: 'ctl-hint' }, 'Connect the FC by USB once so the configurator learns the output names.')
            : pdb.map((r) => {
              const sw = h('button', { type: 'button', role: 'switch', class: 'ctl-switch', dataset: { id: r.id } }, h('span', { class: 'ctl-knob' }));
              sw.onclick = () => {
                const on = sw.getAttribute('aria-checked') === 'true';
                run(`out${r.id}`, 'output', r.id | (on ? 0 : 0x100), `${r.name} ${on ? 'off' : 'on'}`);
              };
              return h('div', { class: 'ctl-out' },
                h('div', { class: 'ctl-out-name' }, h('b', r.name),
                  h('span', { class: 'ctl-tag' }, `CH${r.id}${r.record ? ' · on while recording' : r.boot === 'on' ? ' · on at power-up' : ''}`)),
                feedback(`out${r.id}`), sw);
            }));
        }
        for (const sw of outBox.querySelectorAll('.ctl-switch')) {
          const on = outs ? !!outs[Number(sw.dataset.id) - 1] : false;
          sw.setAttribute('aria-checked', String(on));
          sw.disabled = !u || !outs;
          sw.title = !outs ? 'State unknown until the rocket is heard' : on ? 'On: click to switch off' : 'Off: click to switch on';
        }
        outBox.querySelectorAll('.ctl-fb').forEach(paintFeedback);
      }
      api.onState(paint);
      api.on('command', paint);
      api.on('links', paint);
      api.on('tick', paint);
    },
  },

  commands: {
    title: 'Commands', w: 5, h: 4, min: { w: 3, h: 3 },
    render(el, api) {
      const via = h('span', { class: 'small muted' });
      const grid = h('div', { class: 'gs-cmds' });
      const logEl = h('div', { class: 'gs-cmdlog' });
      const send = async (key, arg) => {
        try { await api.gs.send(key, arg); } catch (e) { toast(e.message, 'error'); }
      };
      const profSel = select({ value: 2, options: (api.fc.config?.osd.profiles || [{ name: 'Pad' }, { name: 'Flight' }, { name: 'Recovery' }]).map((p, i) => [i, p.name]), onChange: () => {} });
      const armRow = h('div', { class: 'row', style: { gap: '4px' } });
      const cmdBtns = GS_COMMANDS.filter((c) => !c.arg && !c.hidden).map((c) => ({ c, b: button(c.label, { small: true, onClick: () => send(c.key) }) }));
      const osdBtn = button('Set OSD', { small: true, onClick: () => send('osd', Number(profSel.value)) });
      fill(grid, cmdBtns.map((x) => x.b), h('span', { class: 'row', style: { gap: '4px' } }, profSel, osdBtn));
      el.append(h('div', { class: 'row-between', style: { marginBottom: '8px' } }, via, armRow), grid, logEl);
      const paint = () => {
        const u = api.gs.uplink();
        const name = { usb: 'USB', mavlink: 'MAVLink', lora: api.gs.links.lora.mode === 'sim' ? 'LoRa (simulated)' : 'LoRa' }[u];
        text(via, u ? `Sending via ${name}` : 'No uplink. Connect USB, the LoRa ground radio or a MAVLink radio.');
        grid.classList.toggle('disabled', !u);
        // Not every command exists on every link (the radios carry the firmware's command set).
        const loraSerial = u === 'lora' && api.gs.links.lora.mode === 'serial';
        for (const { c, b } of cmdBtns) b.disabled = (loraSerial && !c.radio) || (u === 'mavlink' && !mavCommand(c)) || (u === 'lora' && !loraSerial && c.lora === false);
        osdBtn.disabled = u === 'mavlink' || loraSerial;
        // Arm / disarm live in the Rocket control widget.
        fill(armRow);
        fill(logEl, api.gs.cmdLog.slice(0, 4).map((c) => h('div', { class: 'gs-cmd' }, h('span', { class: 'mono muted' }, new Date(c.at).toLocaleTimeString([], { hourCycle: 'h23' })), h('span', c.label), h('span', { class: 'muted' }, `${c.via} · ${c.state}`))));
      };
      paint();
      api.on('links', paint);
      api.on('command', paint);
      api.on('tick', paint);
    },
  },

  power: {
    title: 'Power', w: 5, h: 3, min: { w: 3, h: 2 },
    render(el, api) {
      const ms = [liveMetric('Battery', 'vbat', (v) => v.toFixed(2), 'V'), liveMetric('Current', 'current', (v) => v.toFixed(2), 'A'), liveMetric('Used', 'mah', (v) => v.toFixed(0), 'mAh')];
      const rails = h('div', { class: 'small', style: { marginTop: '8px', display: 'flex', gap: '12px', flexWrap: 'wrap' } });
      el.append(h('div', { class: 'metrics' }, ms), rails);
      let last = '';
      api.onState((gs) => {
        ms.forEach((m) => m.paint(gs));
        // Power board (Foxeer firmware): the five channels, their state over
        // USB or LoRa, click to switch. Names are remembered for LoRa-only use.
        let pdb = api.fc.config?.power?.pdb ? api.fc.config.power.rails : null;
        if (pdb) localStorage.setItem(PDB_KEY, JSON.stringify(pdb.map(({ id, name, short, record }) => ({ id, name, short, record }))));
        else pdb = JSON.parse(localStorage.getItem(PDB_KEY) || 'null');
        if (pdb) pdb = pdb.map((x) => ({ ...x, name: x.name || `CH${x.id}` }));
        const outs = gs.state.outputs || (gs.state.rails && gs.src.rails === 'usb' ? gs.state.rails.slice(0, 5).map((v) => v === 2) : null);
        if (pdb && outs) {
          const key = JSON.stringify([outs, gs.state.recording, pdb.map((x) => x.name)]);
          if (key === last) return;
          last = key;
          return fill(rails,
            h('span', { class: ['chip', gs.state.recording ? 'chip-rec' : 'muted'], title: 'Recording (DVR channels + DJI air unit)' }, gs.state.recording ? '● REC' : 'Not recording'),
            pdb.map((x) => {
              const on = !!outs[x.id - 1];
              // display only: switch outputs in the Rocket control widget
              return h('span', { class: ['chip-toggle', on && 'on'], style: { cursor: 'default' }, title: `${x.name}: ${on ? 'on' : 'off'}${x.record ? ' · on while recording' : ''}` }, x.name);
            }));
        }
        last = '';
        const r = gs.state.rails;
        const cfg = api.fc.config?.power.rails;
        if (!r || !cfg) return fill(rails, h('span', { class: 'muted' }, 'Rail states need the USB or LoRa link'));
        fill(rails, cfg.filter((x) => x.enabled).map((x) => h('span', { class: 'row', style: { gap: '5px' } }, h('span', { class: ['dot', ['dot-off', 'dot-idle', 'dot-ok'][r[x.id - 1]]] }), x.name)));
      });
    },
  },

  recovery: {
    title: 'Recovery & recording', w: 5, h: 3, min: { w: 3, h: 2 },
    render(el, api) {
      const pyro = h('div', { class: 'stack', style: { gap: '4px' } });
      const rec = h('div', { class: 'row-between' });
      const pb = bar(0, 'accent');
      el.append(pyro, h('div', { class: 'hr' }), rec, h('div', { style: { marginTop: '6px' } }, pb));
      api.onState((gs) => {
        const s = gs.state;
        const names = api.fc.config?.recovery.pyro || [1, 2, 3, 4].map((id) => ({ id, name: `P${id}`, enabled: true }));
        fill(pyro, s.pyroCont == null ? h('span', { class: 'small muted' }, 'No pyro data on this link') : names.map((p) => {
          const bit = 1 << (p.id - 1);
          const st = !p.enabled ? ['off', 'Disabled'] : s.pyroFired & bit ? ['accent', 'Fired'] : s.pyroCont & bit ? ['ok', 'Continuity'] : ['err', 'Open'];
          return h('div', { class: 'row-between small' }, h('span', { class: 'row' }, h('span', { class: ['dot', `dot-${st[0]}`] }), `P${p.id} ${p.name}`), h('span', { class: 'mono' }, st[1]));
        }));
        fill(rec, h('span', { class: 'metric-v', style: { color: s.recording ? 'var(--err)' : '' } }, s.recording ? (s.recElapsed ? `REC ${fmt.dur(s.recElapsed)}` : 'REC') : 'Not recording'),
          h('span', { class: 'small muted' }, s.recRemain ? `stops in ${fmt.dur(s.recRemain)}` : ''));
        const tot = (s.recElapsed || 0) + (s.recRemain || 0);
        pb.set(s.recRemain && tot ? s.recElapsed / tot : 0);
      });
    },
  },

  events: {
    title: 'Event log', w: 7, h: 3, min: { w: 3, h: 2 }, flush: true,
    render(el, api) {
      if (!api.fc.connected) return el.append(h('p', { class: 'small muted', style: { padding: '12px 14px' } }, 'Events come over the USB link. Radio links carry telemetry only.'));
      const log = eventLog(api.ctx);
      log.classList.add('gs-fill');
      el.append(log);
    },
  },

  video: {
    title: 'Video', w: 7, h: 5, min: { w: 3, h: 3 }, flush: true,
    render(el, api) { videoWidget(el, api); },
  },

  range: {
    title: 'Range test', w: 7, h: 5, min: { w: 4, h: 4 },
    render(el, api) { rangeWidget(el, api); },
  },

  sim: {
    title: 'Simulator', w: 5, h: 4, min: { w: 3, h: 3 }, simOnly: true,
    render(el, api) { simWidget(el, api); },
  },
};

function chartWidget(title, field, unit, slot, opts) {
  return {
    title, w: 7, h: 4, min: { w: 3, h: 2 },
    render(el, api) {
      const c = new LineChart(el, { series: [{ label: title, slot }], unit, windowMs: 120000, height: Math.max(60, el.clientHeight - 30), decimals: 1, capacity: 20000, ...opts });
      api.onSample((s, kind) => s[field] != null && kind === api.gs.src[field] && c.push(performance.now(), [s[field]]));
      api.onResize(() => { c.wrap.style.height = `${Math.max(60, el.clientHeight - 30)}px`; });
      api.onDestroy(() => c.destroy());
    },
  };
}

async function simLora(api) {
  const { fc, gs } = api;
  const lc = fc.config.telemetry.lora;
  if (!lc.enabled || !fc.config.ports.uarts.some((u) => u.function === 'lora')) {
    const i = fc.config.ports.uarts.findIndex((u) => u.function === 'none');
    fc.set('telemetry.lora.enabled', true);
    fc.set('telemetry.lora.rateHz', Math.max(lc.rateHz, 2));
    if (i >= 0 && !fc.config.ports.uarts.some((u) => u.function === 'lora')) fc.set(`ports.uarts.${i}.function`, 'lora');
    await fc.save();
    toast('LoRa downlink enabled in the simulator (2 Hz)', 'ok');
  }
  try { gs.startSim('lora'); } catch (e) { toast(e.message, 'error'); }
}

// Video
function videoWidget(el, api) {
  const KEY = 'prs.gs.video';
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch {} };
  const video = h('video', { class: 'gs-video', autoplay: true, muted: true, playsInline: true });
  const overlay = h('div', { class: 'gs-overlay', hidden: !prefs.overlay });
  const empty = h('div', { class: 'gs-video-empty' },
    h('b', 'No video'),
    h('span', 'Plug in a USB capture device: an analog receiver into a USB video grabber, or a receiver or goggles with HDMI out into an HDMI capture card. Then pick it here.'));
  const devSel = h('select', { class: 'input select gs-dev' }, h('option', { value: '' }, 'Choose capture device…'));
  const startBtn = button('Start', { small: true, onClick: () => (stream ? stop() : start()) });
  const ovBtn = toggle({ value: !!prefs.overlay, label: 'Overlay', onChange: (v) => { prefs.overlay = v; save(); overlay.hidden = !v; } });
  const recBtn = button('Record', { small: true, variant: 'ghost', onClick: () => (recorder ? stopRec() : startRec()) });
  const fsBtn = button('', { small: true, variant: 'ghost', icon: 'expand', title: 'Full screen', onClick: () => box.requestFullscreen?.().catch(() => {}) });
  const box = h('div', { class: 'gs-video-box gs-fill' }, video, overlay, empty);
  el.append(h('div', { class: 'gs-video-bar' }, devSel, startBtn, ovBtn, recBtn, fsBtn), box);
  let stream = null;
  let recorder = null;

  async function listDevices() {
    const devs = (await navigator.mediaDevices?.enumerateDevices?.() || []).filter((d) => d.kind === 'videoinput');
    fill(devSel, h('option', { value: '' }, devs.length ? 'Choose capture device…' : 'No video devices'), devs.map((d, i) => h('option', { value: d.deviceId, selected: d.deviceId === prefs.device }, d.label || `Video device ${i + 1}`)));
  }
  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) return toast('This browser cannot capture video', 'error');
    try {
      prefs.device = devSel.value || prefs.device;
      save();
      stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: prefs.device ? { exact: prefs.device } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } }, audio: false });
      video.srcObject = stream;
      empty.hidden = true;
      text(startBtn.querySelector('span:last-child'), 'Stop');
      listDevices();
    } catch (e) {
      toast(e.name === 'NotAllowedError' ? 'Camera permission was refused' : `Video: ${e.message}`, 'error');
    }
  }
  function stop() {
    stopRec();
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    empty.hidden = false;
    text(startBtn.querySelector('span:last-child'), 'Start');
  }
  // Record video with the overlay burned in (canvas composite -> WebM).
  function startRec() {
    if (!stream) return toast('Start the video first', 'warn');
    const canvas = h('canvas', { width: video.videoWidth || 1280, height: video.videoHeight || 720 });
    const c = canvas.getContext('2d');
    let raf;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      c.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (!overlay.hidden) {
        c.font = `600 ${Math.round(canvas.height / 26)}px ui-monospace, Menlo, monospace`;
        c.fillStyle = '#fff';
        c.strokeStyle = 'rgba(0,0,0,.8)';
        c.lineWidth = 4;
        overlay.innerText.split('\n').forEach((line, i) => {
          const y = canvas.height - 20 - (overlay.innerText.split('\n').length - 1 - i) * (canvas.height / 22);
          c.strokeText(line, 20, y);
          c.fillText(line, 20, y);
        });
      }
    };
    draw();
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => window.MediaRecorder?.isTypeSupported(m));
    const chunks = [];
    recorder = new MediaRecorder(canvas.captureStream(30), mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : undefined);
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      cancelAnimationFrame(raf);
      download(`prs-ground-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`, new Blob(chunks, { type: 'video/webm' }));
    };
    recorder.start(1000);
    recBtn.classList.add('rec-on');
    text(recBtn.querySelector('span:last-child'), 'Stop rec');
  }
  function stopRec() {
    if (!recorder) return;
    recorder.stop();
    recorder = null;
    recBtn.classList.remove('rec-on');
    text(recBtn.querySelector('span:last-child'), 'Record');
  }
  devSel.addEventListener('change', () => { prefs.device = devSel.value; save(); if (stream) { stop(); start(); } });
  listDevices();
  if (prefs.autostart && prefs.device) start();
  api.onState((gs) => {
    const s = gs.state;
    overlay.innerText = [
      `ALT ${s.alt != null ? s.alt.toFixed(1) : '--'} m   VS ${s.vspeed != null ? fmt.signed(s.vspeed, 1) : '--'}   MAX ${s.maxAlt != null ? s.maxAlt.toFixed(0) : '--'}`,
      `${s.phase != null ? PHASES[s.phase] : '----'}${s.armed ? ' ARMED' : ''}${s.recording ? '  REC' : ''}   ${s.vbat != null ? `${s.vbat.toFixed(2)} V` : ''}   ${gs.links.lora.rssi != null && gs.links.lora.mode ? `LoRa ${gs.links.lora.rssi} dBm` : ''}`,
    ].join('\n');
  });
  api.onDestroy(() => stop());
}

// Simulator controls
function simWidget(el, api) {
  const { fc } = api;
  if (!fc.sim) return el.append(h('p', { class: 'small muted' }, 'Simulator only. Open the simulator to fly a virtual rocket.'));
  const flags = { gpsFail: false, rxFail: false, baroFail: false, imuFail: false };
  el.append(
    h('div', { class: 'row', style: { gap: '6px' } },
      button('Launch', { variant: 'primary', icon: 'rocket', small: true, onClick: async () => { track('sim_launch'); const r = await fc.simControl('launch'); toast(r.msg, r.ok ? 'info' : 'error'); } }),
      button('Reset flight', { small: true, icon: 'refresh', onClick: () => { fc.simControl('reset'); api.gs.clearFlight(); } }),
      button('Drain battery', { small: true, variant: 'ghost', onClick: () => fc.simControl('battery', { soc: 0.03 }) }),
      button('Recharge', { small: true, variant: 'ghost', onClick: () => fc.simControl('battery', { soc: 0.95 }) }),
      button('DVR misses a press', { small: true, variant: 'ghost', onClick: async () => toast((await fc.simControl('dvr_glitch')).msg, 'info') })),
    h('div', { class: 'small muted', style: { margin: '10px 0 4px' } }, 'Fault injection'),
    h('div', { class: 'row', style: { gap: '4px' } }, [['gpsFail', 'GPS'], ['rxFail', 'RX link'], ['baroFail', 'Baro'], ['imuFail', 'IMU']].map(([k, l]) => {
      const b = h('button', { class: 'chip-toggle', type: 'button' }, l);
      b.onclick = () => { flags[k] = !flags[k]; b.classList.toggle('on', flags[k]); fc.simControl('set', { flags: { [k]: flags[k] } }); };
      return b;
    })),
    h('div', { class: 'small muted', style: { margin: '10px 0 4px' } }, 'Transmitter switches'),
    h('div', { class: 'row', style: { gap: '10px' } }, [[6, 'AUX2'], [7, 'AUX3'], [8, 'AUX4']].map(([ch, l]) => toggle({ value: false, label: l, onChange: (v) => fc.simControl('aux', { channel: ch, value: v ? 1900 : 1000 }) }))));
  void FLAG;
}
