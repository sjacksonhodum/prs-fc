import { h, text, fmt, fill } from '../ui/dom.js';
import { panel, field, select, toggle, button } from '../ui/components.js';
import { pageHeader, notice } from '../ui/page.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { BOARD_TARGETS } from '../shared/constants.js';
import { parseHex, binToImage, sha256 } from '../flasher/hex.js';
import { DfuDevice, SimDfuDevice } from '../flasher/dfu.js';

const opts = { target: 'FOXEER_F722_V4', fullErase: false, verify: true, manual: false, simulated: !('usb' in navigator) };
let image = null;

export default {
  id: 'flasher',
  title: 'Firmware flasher',
  icon: 'flasher',
  group: 'Tools',
  offline: true,
  mount(root, ctx) {
    const { fc } = ctx;
    if (fc.connected) {
      opts.target = fc.config.board.target in BOARD_TARGETS ? fc.config.board.target : opts.target;
      if (fc.sim) opts.simulated = true;
    }
    const usb = DfuDevice.supported();

    root.append(pageHeader('Firmware flasher', 'Flash over USB DFU. A connected board is rebooted into its bootloader automatically.'));
    if (!usb) root.append(notice('WebUSB is not available in this browser, so only the simulated flasher works here. Use Chrome or Edge on desktop to flash hardware.'));

    // ---- firmware source
    const fileInfo = h('div');
    const releases = h('div', { class: 'small muted' }, 'Checking for published releases…');
    fetch('./firmware/releases.json').then((r) => r.json()).then((list) => {
      const mine = list.filter((r) => r.target === opts.target);
      if (!mine.length) return fill(releases, 'No published releases for this board yet. Build the firmware and load the .hex below.');
      fill(releases, select({ value: '', options: [['', 'Choose a release…'], ...mine.map((r, i) => [i, `${r.version} · ${r.date}`])], onChange: async (i) => {
        if (i === '') return;
        const rel = mine[i];
        const res = await fetch(rel.url);
        setImage(rel.url.endsWith('.bin') ? binToImage(await res.arrayBuffer()) : parseHex(await res.text()), `${rel.version}`);
      } }));
    }).catch(() => fill(releases, 'Release list unavailable. Load a local file.'));

    const drop = h('div', { class: 'dropzone', tabindex: 0, role: 'button' },
      h('div', h('b', 'Drop a .hex or .bin here'), ' or click to browse'),
      h('div', { class: 'tiny', style: { marginTop: '4px' } }, '.bin files are written at 0x08000000'));
    const fileInput = h('input', { type: 'file', accept: '.hex,.bin', hidden: true });
    drop.onclick = () => fileInput.click();
    drop.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && fileInput.click();
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); loadFile(e.dataTransfer.files[0]); };
    fileInput.onchange = () => loadFile(fileInput.files[0]);

    async function loadFile(f) {
      if (!f) return;
      try {
        const img = f.name.toLowerCase().endsWith('.bin') ? binToImage(await f.arrayBuffer()) : parseHex(await f.text());
        setImage(img, f.name);
      } catch (e) {
        toast(`Could not read firmware: ${e.message}`, 'error');
      }
    }

    async function setImage(img, name) {
      image = { ...img, name, hash: await sha256(img.segments) };
      renderInfo();
    }

    function renderInfo() {
      if (!image) return fill(fileInfo);
      const lo = Math.min(...image.segments.map((s) => s.address));
      const hi = Math.max(...image.segments.map((s) => s.address + s.data.length));
      const t = BOARD_TARGETS[opts.target];
      const flashSize = opts.target.includes('H7') ? 2 * 1024 * 1024 : 512 * 1024;
      const tooBig = hi - 0x08000000 > flashSize;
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

    const source = panel('Firmware', {},
      h('div', { class: 'fields', style: { marginBottom: '14px' } },
        field('Board', select({ value: opts.target, options: Object.entries(BOARD_TARGETS).map(([k, v]) => [k, `${v.label} · ${v.mcu}`]), onChange: (v) => { opts.target = v; renderInfo(); } })),
        field('Release', releases)),
      drop, fileInput, fileInfo);

    const options = panel('Options', {},
      h('div', { class: 'fields' },
        field('Full chip erase', toggle({ value: opts.fullErase, onChange: (v) => (opts.fullErase = v) }), { help: 'Also erases settings. Leave off to erase only the sectors the image uses.' }),
        field('Verify after writing', toggle({ value: opts.verify, onChange: (v) => (opts.verify = v) })),
        field('Board already in DFU', toggle({ value: opts.manual, onChange: (v) => (opts.manual = v) }), { help: 'Hold BOOT while plugging in USB, then turn this on.' }),
        field('Simulated DFU device', toggle({ value: opts.simulated, disabled: !usb, onChange: (v) => (opts.simulated = v) }), { help: 'Runs the whole flash sequence without hardware.' })));

    // ---- progress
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

    const flashBtn = button('Flash firmware', { variant: 'primary', icon: 'flasher', disabled: !image, onClick: () => flash() });
    const progress = panel('Flash', { actions: flashBtn },
      h('div', { class: 'progress-label' }, stage, pct),
      h('div', { class: 'progress' }, barFill),
      h('div', { style: { marginTop: '14px' } }, log));

    const howto = panel('Recovering a board', {},
      h('ol', { class: 'steps small' },
        h('li', 'Unplug USB and any battery.'),
        h('li', 'Hold the BOOT button and plug USB back in.'),
        h('li', 'Turn on "Board already in DFU" and flash.'),
        h('li', 'On Windows, if no device appears, install the WinUSB driver for "STM32 BOOTLOADER" with Zadig.')));

    root.append(h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, source, options), h('div', { class: 'stack' }, progress, howto)));
    renderInfo();

    async function flash() {
      if (!image) return;
      if (!(await confirmDialog({ title: 'Flash firmware?', body: `Writes ${image.name} to a ${BOARD_TARGETS[opts.target].label}. Do not unplug the board until it finishes.`, confirm: 'Flash' }))) return;
      flashBtn.disabled = true;
      log.textContent = '';
      let dev;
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
        toast('Firmware flashed', 'ok');
      } catch (e) {
        if (e.name === 'NotFoundError') {
          L('No device selected.');
          setProgress('Cancelled', null);
        } else {
          L(`ERROR: ${e.message}`);
          setProgress('Failed', null);
          toast(`Flashing failed: ${e.message}`, 'error', 6000);
        }
      } finally {
        await dev?.close();
        flashBtn.disabled = !image;
      }
    }
  },
};
