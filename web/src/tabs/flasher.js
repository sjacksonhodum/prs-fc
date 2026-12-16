import { h, text, fmt, fill } from '../ui/dom.js';
import { baseFirmwareInfo } from '../ui/submitboard.js';
import { panel, field, select, toggle, button, number, segmented, metric } from '../ui/components.js';
import { pageHeader, notice } from '../ui/page.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { BOARD_TARGETS, DEFAULT_TARGET } from '../shared/constants.js';
import { parseHex, binToImage, sha256 } from '../flasher/hex.js';
import { DfuDevice, SimDfuDevice } from '../flasher/dfu.js';
import { track } from '../core/stats.js';
import { targetPicker } from '../ui/targetpicker.js';
import { loadReleases, takeFlashWant, updateFor } from '../core/updates.js';
import { compareVersions, shortVersion } from '../shared/version.js';
import { flashEsp, espImageLayout, espAppImage, RadioConsole, SerialRadioTransport, openFcRadio, radioEstimate, RADIO_PRESETS, RADIO_BAUD, ROCKET_RADIO_BAUD } from '../flasher/esp.js';

// What can be flashed: the flight computer (STM32, USB DFU) and the two PRS
// LoRa radios (Heltec V3, ESP32-S3 over Web Serial). `target` matches
// releases.json (web/scripts/firmware-release.mjs).
const DEVICES = {
  fc: { label: 'Flight computer', sub: 'Foxeer H743', target: DEFAULT_TARGET },
  heltec_rocket: { label: 'Rocket radio', sub: 'Heltec V3 · LoRa · in the rocket, wired to the FC', target: 'HELTEC_ROCKET' },
  heltec_ground: { label: 'Ground radio', sub: 'Heltec V3 · LoRa · plugged into this PC', target: 'HELTEC_GROUND' },
};

const opts = { device: 'fc', target: DEFAULT_TARGET, fullErase: false, verify: true, manual: false, simulated: !('usb' in navigator), espErase: false, espVia: null };
const images = {};          // per device: { segments | data, name, hash, size }
let espPort = null;         // the last Heltec port, reused by the settings panel

export const communityIds = () => communityTargets.map((c) => c.id);

// Board targets submitted by the community (targets/*.json, built into targets.json).
let communityTargets = [];
fetch('./targets.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : [])).then((l) => { communityTargets = l; }).catch(() => {});

const RADIO_KEY = 'prs.loraRadio';
const radioForm = { freqMHz: 915, sf: 8, bwKHz: 500, cr: 5, powerDbm: 22, net: 1, ...JSON.parse(localStorage.getItem(RADIO_KEY) || '{}') };

export default {
  id: 'flasher',
  title: 'Firmware flasher',
  icon: 'flasher',
  group: 'Tools',
  offline: true,
  mount(root, ctx) {
    const { fc } = ctx;
    if (fc.connected && fc.sim) opts.simulated = true;

    root.append(pageHeader('Firmware flasher', 'Flash the flight computer and the two LoRa radios. Pick a device first.'));
    const chooser = h('div', { class: 'device-pick' });
    const body = h('div');
    const paintChooser = () => fill(chooser, Object.entries(DEVICES).map(([id, d]) => {
      const sub = id === 'fc' ? BOARD_TARGETS[opts.target]?.label || opts.target.replace(/_/g, ' ') : d.sub;
      const b = h('button', { type: 'button', class: ['device-card', opts.device === id && 'active'] }, h('b', d.label), h('span', { class: 'tiny muted' }, sub));
      b.onclick = () => {
        opts.device = id;
        paintChooser();
        render();
      };
      return b;
    }));
    paintChooser();
    root.append(chooser, body);

    function render() {
      fill(body);
      if (opts.device === 'fc') mountFc(body, fc);
      else mountEsp(body, opts.device, fc, ctx);
    }
    render();
  },
};

// Shared bits
function releasePicker(target, onPick) {
  const el = h('div', { class: 'small muted release-pick' }, 'Checking for published releases…');
  loadReleases().then((list) => {
    const mine = list.filter((r) => r.target === target)
      .sort((a, b) => (a.channel === b.channel ? compareVersions(b.version, a.version) : a.channel === 'stable' ? -1 : 1));
    if (!mine.length) return fill(el, 'No published release for this board yet. Load a .bin below.');
    const load = async (rel) => onPick(rel, await fetch(rel.url));
    const want = takeFlashWant();
    const pick = want?.target === target ? mine.findIndex((r) => r.version === want.version) : -1;
    fill(el, select({ value: pick >= 0 ? pick : '', options: [['', 'Choose a release…'], ...mine.map((r, i) => [i, `${shortVersion(r.version)} · ${r.channel === 'stable' ? 'stable' : 'dev build'} · ${r.date}`])], onChange: (i) => i !== '' && load(mine[i]) }));
    if (pick >= 0) load(mine[pick]);
  });
  return el;
}

function dropzone(accept, hint, onFile) {
  const drop = h('div', { class: 'dropzone', tabindex: 0, role: 'button' },
    h('div', h('b', `Drop a ${accept.split(',').join(' or ')} here`), ' or click to browse'),
    h('div', { class: 'tiny', style: { marginTop: '4px' } }, hint));
  const input = h('input', { type: 'file', accept, hidden: true });
  drop.onclick = () => input.click();
  drop.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && input.click();
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]); };
  input.onchange = () => input.files[0] && onFile(input.files[0]);
  return [drop, input];
}

function progressPanel(title, flashBtn) {
  const stage = h('span', 'Idle');
  const pct = h('span', { class: 'mono' }, '');
  const barFill = h('div', { class: 'progress-fill' });
  const log = h('div', { class: 'flash-log' }, 'Load a firmware file to begin.\n');
  const L = (s) => {
    log.textContent += `${s}\n`;
    log.scrollTop = log.scrollHeight;
  };
  const setProgress = (name, f) => {
    text(stage, name);
    text(pct, f == null ? '' : `${Math.round(f * 100)}%`);
    barFill.style.width = `${(f ?? 0) * 100}%`;
  };
  const el = panel(title, { actions: flashBtn },
    h('div', { class: 'progress-label' }, stage, pct),
    h('div', { class: 'progress' }, barFill),
    h('div', { style: { marginTop: '14px' } }, log));
  return { el, L, setProgress, clear: () => (log.textContent = '') };
}

// Flight computer (DFU)
function mountFc(root, fc) {
  const detected = fc.connected && !fc.sim && BOARD_TARGETS[fc.info?.board] ? fc.info.board : null;
  if (detected && !opts.targetPicked) opts.target = detected;
  const usb = DfuDevice.supported();
  if (!usb) root.append(notice('WebUSB is not available in this browser, so only the simulated flasher works here. Use Chrome or Edge on desktop to flash hardware.'));
  const fileInfo = h('div');
  // A community target is a generic firmware plus a pin map.
  const community = communityTargets.find((c) => c.id === opts.target);
  const fwTarget = community?.firmware || opts.target;
  const t = community ? { ...BOARD_TARGETS[fwTarget], label: community.label }
    : BOARD_TARGETS[opts.target] || { label: opts.target.replace(/_/g, ' '), mcu: 'STM32', mcuFlashBytes: 2 * 1024 * 1024 };

  const releases = releasePicker(fwTarget, async (rel, res) => {
    setImage(rel.url.endsWith('.bin') ? binToImage(await res.arrayBuffer()) : parseHex(await res.text()), `${rel.version}`, true);
  });
  const [drop, fileInput] = dropzone('.hex,.bin', '.bin files are written at 0x08000000', async (f) => {
    try {
      setImage(f.name.toLowerCase().endsWith('.bin') ? binToImage(await f.arrayBuffer()) : parseHex(await f.text()), f.name);
    } catch (e) {
      toast(`Could not read firmware: ${e.message}`, 'error');
    }
  });

  async function setImage(img, name, release = false) {
    images.fc = { ...img, name, release, hash: await sha256(img.segments) };
    renderInfo();
  }

  function renderInfo() {
    const image = images.fc;
    if (!image) { flashBtn.disabled = true; return fill(fileInfo); }
    const lo = Math.min(...image.segments.map((s) => s.address));
    const hi = Math.max(...image.segments.map((s) => s.address + s.data.length));
    const tooBig = hi - 0x08000000 > t.mcuFlashBytes;
    const outside = lo < 0x08000000;
    fill(fileInfo,
      h('dl', { class: 'kv', style: { marginTop: '14px' } },
        h('dt', 'File'), h('dd', image.name),
        h('dt', 'Size'), h('dd', fmt.bytes(image.size)),
        h('dt', 'Address range'), h('dd', `0x${lo.toString(16)} – 0x${hi.toString(16)}`),
        h('dt', 'Segments'), h('dd', image.segments.length),
        h('dt', 'SHA-256'), h('dd', { title: image.hash }, `${image.hash.slice(0, 16)}…`)),
      tooBig && notice(`Image is larger than the ${t.mcu} flash.`, 'err'),
      outside && notice('Image starts below 0x08000000. It is not an STM32 application image.', 'err'));
    flashBtn.disabled = tooBig || outside;
  }

  const boardField = h('span', { class: 'small muted' }, `${t.label} · ${t.mcu}`);
  loadReleases().then((list) => {
    boardField.replaceWith(targetPicker({
      value: opts.target, releases: list, community: communityTargets, detected,
      onChange: (id) => {
        opts.target = id; opts.targetPicked = true; delete images.fc; fill(root); mountFc(root, fc);
        if (BOARD_TARGETS[id]?.generic) baseFirmwareInfo(BOARD_TARGETS[id].mcu);
      },
    }));
  });

  const source = panel('Firmware', {},
    h('div', { class: 'fields', style: { marginBottom: '14px' } },
      field('Board', boardField),
      field('Release', releases)),
    drop, fileInput, fileInfo);

  const options = panel('Options', {},
    h('div', { class: 'fields' },
      field('Full chip erase', toggle({ value: opts.fullErase, onChange: (v) => (opts.fullErase = v) }), { help: 'Also erases settings. Leave off to erase only the sectors the image uses.' }),
      field('Verify after writing', toggle({ value: opts.verify, onChange: (v) => (opts.verify = v) })),
      field('Board already in DFU', toggle({ value: opts.manual, onChange: (v) => (opts.manual = v) }), { help: 'Hold BOOT while plugging in USB, then turn this on.' }),
      field('Simulated DFU device', toggle({ value: opts.simulated, disabled: !usb, onChange: (v) => (opts.simulated = v) }), { help: 'Runs the whole flash sequence without hardware.' })));

  const flashBtn = button('Flash firmware', { variant: 'primary', icon: 'flasher', disabled: true, onClick: () => flash() });
  const prog = progressPanel('Flash', flashBtn);
  const { L, setProgress } = prog;

  const howto = panel('Recovering a board', {},
    h('ol', { class: 'steps small' },
      h('li', 'Unplug USB and any battery.'),
      h('li', 'Hold the BOOT button and plug USB back in.'),
      h('li', 'Turn on "Board already in DFU" and flash.'),
      h('li', 'On Windows, if no device appears, install the WinUSB driver for "STM32 BOOTLOADER" with Zadig.')));

  root.append(h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, source, options), h('div', { class: 'stack' }, prog.el, howto)));
  renderInfo();

  async function flash() {
    const image = images.fc;
    if (!image) return;
    if (!(await confirmDialog({ title: 'Flash firmware?', body: `Writes ${image.name} to a ${t.label}. Do not unplug the board until it finishes.`, confirm: 'Flash' }))) return;
    flashBtn.disabled = true;
    prog.clear();
    let dev;
    const t0 = Date.now();
    const method = opts.simulated ? 'sim' : 'dfu';
    const fw = image.release ? image.name.slice(0, 40) : 'local file';   // never the file name
    const report = (ok) => track('flash', 'fc', { method, ok, seconds: Math.round((Date.now() - t0) / 1000), fw });
    track('flash_start', 'fc', { method, fw });
    try {
      if (opts.simulated) {
        if (fc.connected && fc.sim && !opts.manual) {
          L('Rebooting simulator into DFU…');
          await fc.reboot(true);
        }
        dev = new SimDfuDevice(L);
      } else {
        if (fc.connected && !opts.manual) {
          L('Rebooting flight controller into DFU bootloader…');
          await fc.reboot(true);
          await new Promise((r) => setTimeout(r, 1500));
        }
        setProgress('Waiting for DFU device', null);
        let usbDev = await DfuDevice.find();
        if (!usbDev) {
          L('Select "STM32 BOOTLOADER" in the browser prompt.');
          usbDev = await DfuDevice.request();
        }
        dev = new DfuDevice(usbDev, L);
      }
      await dev.open();
      const lo = Math.min(...image.segments.map((s) => s.address));
      const hi = Math.max(...image.segments.map((s) => s.address + s.data.length));
      setProgress('Erasing', 0);
      if (opts.fullErase) {
        await dev.massErase();
        setProgress('Erasing', 1);
      } else await dev.eraseRange(lo, hi, (f) => setProgress('Erasing', f));
      const total = image.size;
      let done = 0;
      for (const seg of image.segments) {
        L(`Writing ${fmt.bytes(seg.data.length)} at 0x${seg.address.toString(16)}`);
        await dev.write(seg.address, seg.data, (f) => setProgress('Writing', (done + f * seg.data.length) / total));
        done += seg.data.length;
      }
      if (opts.verify) {
        done = 0;
        for (const seg of image.segments) {
          await dev.verify(seg.address, seg.data, (f) => setProgress('Verifying', (done + f * seg.data.length) / total));
          done += seg.data.length;
        }
        L('Verify OK');
      }
      await dev.leave(lo);
      setProgress('Done', 1);
      L(`Flashed ${image.name} successfully.`);
      if (community) {
        try { localStorage.setItem('prs.pendingBoard', JSON.stringify(community)); } catch {}
        L(`Connect when it restarts: the configurator applies the ${community.label} pins, then reboots the board once.`);
      } else if (t.generic) {
        L('This is a base firmware: connect, then fill in Ports & modules → Board pins (or import them from Betaflight) and save. Once it works, Submit as target there.');
      }
      toast('Firmware flashed', 'ok');
      report(true);
    } catch (e) {
      if (e.name === 'NotFoundError') {
        track('flash_cancel', 'fc', { method, seconds: Math.round((Date.now() - t0) / 1000) });
        L('No device selected.');
        setProgress('Cancelled', null);
      } else {
        report(false);
        L(`ERROR: ${e.message}`);
        setProgress('Failed', null);
        toast(`Flashing failed: ${e.message}`, 'error', 6000);
      }
    } finally {
      await dev?.close();
      flashBtn.disabled = !images.fc;
    }
  }
}

// LoRa radios (ESP32-S3)
function mountEsp(root, device, fc, ctx) {
  const d = DEVICES[device];
  const serial = 'serial' in navigator;
  if (!serial) root.append(notice('Web Serial is not available in this browser. Use Chrome or Edge on desktop to flash the radios.', 'err'));
  // The rocket radio, once installed, is reached through the FC's USB (like
  // flashing an ELRS receiver through Betaflight passthrough).
  const fcReady = () => fc.connected && !fc.sim;
  if (opts.espVia == null) opts.espVia = fcReady() ? 'fc' : 'usb';
  const via = () => (device === 'heltec_rocket' ? opts.espVia : 'usb');
  const fileInfo = h('div');

  const releases = releasePicker(d.target, async (rel, res) => setImage(new Uint8Array(await res.arrayBuffer()), rel.version));
  const [drop, fileInput] = dropzone('.bin', 'firmware-merged.bin from lora/.pio/build/<env>/ (or a plain app .bin, written at 0x10000)', async (f) => setImage(new Uint8Array(await f.arrayBuffer()), f.name));

  async function setImage(data, name) {
    try {
      const layout = espImageLayout(data);
      const digest = await crypto.subtle.digest('SHA-256', data);
      const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
      images[device] = { data, name, hash, layout };
      renderInfo();
    } catch (e) {
      toast(`Could not use this file: ${e.message}`, 'error');
    }
  }

  function renderInfo() {
    const img = images[device];
    flashBtn.disabled = !img || (via() === 'usb' ? !serial : !fcReady());
    if (!img) return fill(fileInfo);
    const other = device === 'heltec_rocket' ? 'ground' : 'rocket';
    const wrongRole = new RegExp(other, 'i').test(img.name);
    fill(fileInfo,
      h('dl', { class: 'kv', style: { marginTop: '14px' } },
        h('dt', 'File'), h('dd', img.name),
        h('dt', 'Size'), h('dd', fmt.bytes(img.data.length)),
        h('dt', 'Written at'), h('dd', via() === 'fc' ? 'App only, over the air through the FC (the bootloader stays)' : `0x${img.layout.address.toString(16)}${img.layout.merged ? ' (bootloader + partitions + app)' : ' (app only)'}`),
        h('dt', 'SHA-256'), h('dd', { title: img.hash }, `${img.hash.slice(0, 16)}…`)),
      wrongRole && notice(`The file name says "${other}". This page flashes the ${d.label.toLowerCase()}.`, 'warn'));
  }

  const source = panel('Firmware', {},
    h('div', { class: 'fields', style: { marginBottom: '14px' } },
      field('Device', h('span', `${d.label} · Heltec WiFi LoRa 32 V3 (ESP32-S3)`)),
      field('Release', releases)),
    drop, fileInput, fileInfo);

  const viaNote = h('div');
  const paintVia = () => {
    fill(viaNote, via() === 'fc' && !fcReady() && notice('Connect the flight computer (top right) first. The rocket radio must already run PRS LoRa firmware: the first flash is over the Heltec\'s own USB-C.', 'warn'));
    renderInfo();
  };
  const options = panel('Options', {},
    h('div', { class: 'fields' },
      device === 'heltec_rocket' && field('Connection', segmented({ small: true, value: opts.espVia, options: [['fc', 'Through the flight computer'], ['usb', 'Heltec USB-C']], onChange: (v) => { opts.espVia = v; paintVia(); } }),
        { help: 'Through the flight computer: leave the radio wired in the rocket and plug in only the FC. Updates the firmware and settings over the FC\'s UART (about 40 s). Heltec USB-C: the first flash, or to recover a radio that no longer boots.' }),
      field('Erase all flash first', toggle({ value: opts.espErase, onChange: (v) => (opts.espErase = v) }), { help: 'USB-C only. Also clears the saved radio settings (they go back to the defaults).' })),
    viaNote);

  const flashBtn = button('Flash radio', { variant: 'primary', icon: 'flasher', disabled: true, onClick: () => flash() });
  const prog = progressPanel('Flash', flashBtn);
  const { L, setProgress } = prog;

  const wiring = device === 'heltec_rocket'
    ? panel('Wiring in the rocket', {},
      h('ol', { class: 'steps small' },
        h('li', 'Screw the antenna on before powering the board. Transmitting without one can damage the radio.'),
        h('li', 'Recommended: Heltec pin 7 → FC R7, Heltec pin 6 → FC T7 (the link UART, RX_UART in firmware/include/config.h). The pins labelled TX/RX also work (TX → R7, RX → T7), but then the Heltec\'s USB-C can\'t flash while the FC is wired: update through the flight computer.'),
        h('li', 'Heltec 5V → FC 5V pad, GND → GND. Turn the OLED off with the PRG button if you like; it does not matter for the radio.'),
        h('li', 'The OLED shows "FC OK … 6/7" (or "TXRX") once frames arrive, and "GND -80dBm LQ100%" once the ground radio is heard.')))
    : panel('Using the ground radio', {},
      h('ol', { class: 'steps small' },
        h('li', 'Screw the antenna on, then plug the board into this PC.'),
        h('li', 'Ground station › Links › LoRa radio › Connect, and pick its port.'),
        h('li', 'The PRG button cycles the OLED pages: flight, recovery (last GPS fix), link, events.'),
        h('li', 'It needs no PC to work: after landing, the recovery page shows the last position.')));

  const help = panel('If the board is not found', {},
    h('ul', { class: 'small' },
      h('li', 'Use a USB-C data cable (some are charge-only).'),
      h('li', 'Wired into the rocket? Take the Heltec\'s 5V wire off first (TX/RX can stay). Otherwise its USB tries to power the whole FC and the flash drops out.'),
      h('li', 'Hold PRG, tap RST, release PRG: the board waits in its bootloader. Then flash.'),
      h('li', 'The USB chip is a CP2102 (Silicon Labs). macOS and Windows 11 include the driver; older Windows may need it from silabs.com.')));

  root.append(
    h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, source, options, wiring), h('div', { class: 'stack' }, prog.el, help)),
    radioSettingsPanel(device, fc, via));
  paintVia();
  const onConn = () => root.isConnected && paintVia();
  ctx.on('connected', onConn);
  ctx.on('disconnected', onConn);

  async function flash() {
    const img = images[device];
    if (!img) return;
    const overFc = via() === 'fc';
    if (!(await confirmDialog({ title: `Flash the ${d.label.toLowerCase()}?`, body: overFc ? `Sends ${img.name} to the rocket radio through the flight computer. Keep the FC on USB and powered until it finishes (about 40 s).` : `Writes ${img.name} to a Heltec V3. Do not unplug it until it finishes.`, confirm: 'Flash' }))) return;
    flashBtn.disabled = true;
    prog.clear();
    if (overFc) return flashOverFc(img).finally(() => (flashBtn.disabled = !images[device]));
    const t0 = Date.now();
    const report = (ok) => track('flash', device, { method: 'usb', ok, seconds: Math.round((Date.now() - t0) / 1000) });
    track('flash_start', device, { method: 'usb' });
    try {
      L('Select the Heltec\'s port (CP2102 / "USB to UART") in the browser prompt.');
      const port = await navigator.serial.requestPort();
      espPort = port;
      await flashEsp(port, img.data, { eraseAll: opts.espErase, log: L, progress: setProgress });
      setProgress('Done', 1);
      L(`Flashed ${img.name}. Set the radio settings below (both radios must match).`);
      toast('Radio flashed', 'ok');
      report(true);
    } catch (e) {
      if (e.name === 'NotFoundError') {
        track('flash_cancel', device, { method: 'usb', seconds: Math.round((Date.now() - t0) / 1000) });
        L('No port selected.');
        setProgress('Cancelled', null);
      } else {
        report(false);
        L(`ERROR: ${e.message}`);
        setProgress('Failed', null);
        toast(`Flashing failed: ${e.message}`, 'error', 6000);
      }
    } finally {
      flashBtn.disabled = !images[device];
    }
  }

  // The radio did not answer through the FC: work out which direction is broken.
  async function whyNoAnswer() {
    let age = null;
    try { age = (await fc.downlink())?.crsf?.radioAgeMs ?? null; } catch {}
    if (age == null || age > 2000) {
      return 'The FC hears nothing from the rocket radio, so its replies never arrive. Telemetry reaching the ground only proves the FC → radio wire. '
        + 'Check the radio → FC wire: Heltec pin 7 (or the pin labelled TX) to the FC R pad of the link UART, and a shared ground. '
        + 'If the wire is right, the radio may run old firmware (90b0f6e or earlier): flash it once over its USB-C with the 5V wire off.';
    }
    return 'The FC hears the rocket radio, but it does not answer commands. It is running firmware without passthrough (90b0f6e or earlier): '
      + 'flash it once over its USB-C with the 5V wire off. After that, updates through the FC work.';
  }

  async function flashOverFc(img) {
    let con;
    const t0 = Date.now();
    const report = (ok) => track('flash', 'rocket', { method: con?.transport.constructor.name === 'FcBridgeTransport' ? 'fc-bridge' : 'fc-passthrough', ok, seconds: Math.round((Date.now() - t0) / 1000), lost: con?.otaStats?.lost, crc: con?.otaStats?.crc });
    track('flash_start', 'rocket', { method: 'fc' });   // bridge or passthrough isn't known yet
    try {
      const app = espAppImage(img.data);
      setProgress('Connecting', null);
      L('Opening the radio through the flight computer (telemetry pauses)…');
      con = await openFcRadio(fc, L);
      L(con.transport.constructor.name === 'FcBridgeTransport' ? 'FC is bridging USB to the radio.' : 'Using the FC passthrough.');
      const before = await con.readCfg().catch(() => null);
      if (!before) throw new Error(await whyNoAnswer());
      if (before.role !== 'rocket') throw new Error(`That radio runs the ${before.role} firmware`);
      L(`Radio: ${before.role} firmware ${before.fw}`);
      L(`Sending ${fmt.bytes(app.length)} app image…`);
      const t0 = performance.now();
      let shown = 0;
      await con.ota(app, (f) => {
        setProgress('Writing', f);
        if (f >= shown + 0.25 && f < 1) { shown = Math.floor(f * 4) / 4; L(`${Math.round(shown * 100)}% written…`); }
      });
      const os = con.otaStats || {};
      L(`Written and verified in ${((performance.now() - t0) / 1000).toFixed(0)} s (${os.chunks} chunks, ${os.lost} lost, ${os.crc} corrupted${os.restarts ? `, radio restarted ${os.restarts}×` : ''}${os.rebridged ? `, FC bridge re-opened ${os.rebridged}×` : ''}${con.transport.retries ? `, ${con.transport.retries} FC requests resent` : ''}). Restarting the radio…`);
      if (os.lost + os.crc > os.chunks / 10) L('Many lines were lost on the FC → radio wire. If the FC is on the Heltec pins labelled TX/RX, move it to pins 6/7: the labelled pins are shared with the Heltec USB chip.');
      setProgress('Restarting', null);
      await new Promise((r) => setTimeout(r, 2500));
      const after = await con.readCfg().catch(() => null);
      setProgress('Done', 1);
      L(after ? `Radio back up: firmware ${after.fw}, settings kept.` : 'Done. The radio did not answer yet; it may still be starting.');
      toast('Rocket radio updated', 'ok');
      report(true);
    } catch (e) {
      report(false);
      L(`ERROR: ${e.message}`);
      if (/No reply/.test(e.message) && con) {
        // Is the radio still there? A short command tells a dead radio from lost long lines.
        const alive = await con.request('ID?', (l) => (/PRS-LORA/.test(l) ? true : null), 1500).catch(() => false);
        L(alive
          ? 'The radio still answers short commands, so long update lines are being lost on the FC → radio wire. Check that wire and the ground. If it is on the Heltec pins labelled TX/RX, move it to pins 6/7 (those are shared with the Heltec USB chip).'
          : 'The radio stopped answering completely: it may have restarted or hung. Power-cycle it (unplug the FC battery and USB), then try again. Its old firmware is still in place.');
      }
      setProgress('Failed', null);
      toast(`Update failed: ${e.message}`, 'error', 6000);
      try { await con?.request('OTAABORT', (l) => (/aborted/.test(l) ? true : null), 1000); } catch {}
    } finally {
      await con?.close();
    }
  }
}

// Radio settings
function radioSettingsPanel(device, fc, via) {
  let con = null;
  const status = h('span', { class: 'panel-sub' }, 'Not connected');
  const current = h('div', { class: 'small muted' }, 'Connect to read what the radio is set to.');
  const est = { rate: metric('Data', { unit: 'B/s' }), fast: metric('Flight updates', { unit: 'Hz' }), air: metric('Packet', { unit: 'ms' }), range: metric('Range, rough', { unit: 'km' }) };
  const estNote = h('div', { class: 'tiny muted', style: { marginTop: '6px' } });
  const fields = h('div', { class: 'fields' });

  const save = () => localStorage.setItem(RADIO_KEY, JSON.stringify(radioForm));
  function renderEst() {
    const e = radioEstimate(radioForm);
    est.rate.set(Math.round(e.bytesPerSec));
    est.fast.set(e.fastHz.toFixed(1));
    est.air.set(e.packetMs.toFixed(0));
    est.range.set(e.rangeKm >= 10 ? Math.round(e.rangeKm) : e.rangeKm.toFixed(1));
    fill(estNote, `Sensitivity about ${e.sensDbm.toFixed(0)} dBm. Range is line of sight with the stock antennas and a 20 dB margin; on the ground after landing expect a small fraction of it.`);
  }
  function renderFields() {
    const preset = RADIO_PRESETS.find((p) => p.sf === radioForm.sf && p.bwKHz === radioForm.bwKHz)?.id ?? '';
    fill(fields,
      field('Preset', segmented({ small: true, value: preset, options: RADIO_PRESETS.map((p) => [p.id, p.label]), onChange: (id) => {
        const p = RADIO_PRESETS.find((x) => x.id === id);
        radioForm.sf = p.sf;
        radioForm.bwKHz = p.bwKHz;
        save();
        renderFields();
      } }), { help: RADIO_PRESETS.map((p) => `${p.label}: SF${p.sf} / ${p.bwKHz} kHz, ${p.help.toLowerCase()}`).join('. ') + '.' }),
      field('Frequency', number({ value: radioForm.freqMHz, min: 150, max: 960, step: 0.025, unit: 'MHz', onChange: (v) => { radioForm.freqMHz = v; save(); renderEst(); } }), { help: 'Use your board\'s band: 902–928 MHz (US, 915 default) or 863–870 MHz (EU, 868). Keep clear of any 900 MHz RC link.' }),
      field('Spreading factor', segmented({ small: true, value: radioForm.sf, options: [7, 8, 9, 10, 11, 12].map((x) => [x, `SF${x}`]), onChange: (v) => { radioForm.sf = v; save(); renderFields(); } })),
      field('Bandwidth', segmented({ small: true, value: radioForm.bwKHz, options: [[125, '125'], [250, '250'], [500, '500 kHz']], onChange: (v) => { radioForm.bwKHz = v; save(); renderFields(); } })),
      field('Coding rate', segmented({ small: true, value: radioForm.cr, options: [[5, '4/5'], [6, '4/6'], [7, '4/7'], [8, '4/8']], onChange: (v) => { radioForm.cr = v; save(); renderEst(); } })),
      field('TX power', number({ value: radioForm.powerDbm, min: -9, max: 22, unit: 'dBm', onChange: (v) => { radioForm.powerDbm = v; save(); renderEst(); } }), { help: '22 dBm is the SX1262 maximum.' }),
      field('Network id', number({ value: radioForm.net, min: 0, max: 255, onChange: (v) => { radioForm.net = v; save(); } }), { help: 'Radios with a different id ignore each other, so two rockets can share a frequency. Not security.' }));
    renderEst();
  }
  renderFields();

  const connectBtn = button('Connect', { small: true, onClick: () => connect() });
  const readBtn = button('Read', { small: true, variant: 'ghost', disabled: true, onClick: () => read() });
  const applyBtn = button('Apply to radio', { small: true, variant: 'primary', disabled: true, onClick: () => apply() });
  const discBtn = button('Disconnect', { small: true, variant: 'ghost', disabled: true, onClick: () => disconnect() });

  async function connect() {
    try {
      if (via() === 'fc') con = await openFcRadio(fc, (m) => toast(m, 'info', 6000));
      else {
        const port = espPort && !espPort.readable ? espPort : await navigator.serial.requestPort();
        espPort = port;
        con = new RadioConsole(new SerialRadioTransport(port, device === 'heltec_rocket' ? ROCKET_RADIO_BAUD : RADIO_BAUD));
      }
      if (via() !== 'fc') await con.open();          // openFcRadio has opened it already
      text(status, 'Connected, asking the radio…');
      await new Promise((r) => setTimeout(r, 300));
      await read().catch(async () => {
        // it may have just reset: give it a moment and ask again
        await new Promise((r) => setTimeout(r, 1500));
        await read();
      });
      [readBtn, applyBtn, discBtn].forEach((b) => (b.disabled = false));
      connectBtn.disabled = true;
    } catch (e) {
      if (e.name !== 'NotFoundError') toast(e.message, 'error');
      await disconnect();
    }
  }
  async function read() {
    const c = await con.readCfg();
    const expected = device === 'heltec_rocket' ? 'rocket' : 'ground';
    const up = updateFor(c.role === 'rocket' ? 'HELTEC_ROCKET' : 'HELTEC_GROUND', c.fw);
    text(status, `${c.role} radio · fw ${shortVersion(c.fw)} · ${con.label}${up ? ` · update ${shortVersion(up.latest.version)} available: flash it above` : ''}`);
    fill(current,
      `On the radio: ${c.freqMHz.toFixed(3)} MHz · SF${c.sf} · ${c.bwKHz} kHz · 4/${c.cr} · ${c.powerDbm} dBm · net ${c.net}`,
      c.role !== expected && h('div', { style: { color: 'var(--warn)' } }, `This board runs the ${c.role} firmware. Pick "${c.role === 'rocket' ? 'Rocket' : 'Ground'} radio" above or flash it.`));
    return c;
  }
  async function apply() {
    try {
      const c = await con.applyCfg(radioForm);
      await read();
      toast(`Saved on the ${c.role} radio. Set the other radio to the same values.`, 'ok', 5000);
    } catch (e) {
      toast(`Radio refused: ${e.message}`, 'error');
    }
  }
  async function disconnect() {
    await con?.close();
    con = null;
    text(status, 'Not connected');
    [readBtn, applyBtn, discBtn].forEach((b) => (b.disabled = true));
    connectBtn.disabled = false;
  }

  return panel('LoRa radio settings', { sub: status, actions: h('div', { class: 'row', style: { gap: '4px' } }, connectBtn, readBtn, applyBtn, discBtn) },
    notice('Both radios must use the same frequency, spreading factor, bandwidth, coding rate and network id. Apply here, then connect the other radio and apply again (the form remembers the values).', 'info'),
    h('div', { style: { margin: '10px 0' } }, current),
    h('div', { class: 'cols-2' }, fields, h('div', h('div', { class: 'metrics' }, Object.values(est)), estNote)));
}
