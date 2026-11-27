// STM32 DfuSe (DFU 1.1a + ST extensions) over WebUSB.
const REQ = { DETACH: 0, DNLOAD: 1, UPLOAD: 2, GETSTATUS: 3, CLRSTATUS: 4, GETSTATE: 5, ABORT: 6 };
const STATE = { appIDLE: 0, appDETACH: 1, dfuIDLE: 2, dfuDNLOAD_SYNC: 3, dfuDNBUSY: 4, dfuDNLOAD_IDLE: 5, dfuMANIFEST_SYNC: 6, dfuMANIFEST: 7, dfuMANIFEST_WAIT_RESET: 8, dfuUPLOAD_IDLE: 9, dfuERROR: 10 };
export const DFU_FILTERS = [{ vendorId: 0x0483, productId: 0xdf11 }];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseMemoryLayout(name) {
  // "@Internal Flash  /0x08000000/04*016Kg,01*064Kg,07*128Kg"
  const m = name?.match(/^@([^/]+)\/(0x[0-9a-fA-F]+)\/(.+)$/);
  if (!m) return null;
  let addr = parseInt(m[2], 16);
  const sectors = [];
  for (const part of m[3].split(',')) {
    const p = part.trim().match(/^(\d+)\*(\d+)([ KM ])(\w)$/);
    if (!p) continue;
    const mult = p[3] === 'K' ? 1024 : p[3] === 'M' ? 1048576 : 1;
    const size = Number(p[2]) * mult;
    const props = p[4].charCodeAt(0) - 0x60; // a..g bitfield
    for (let i = 0; i < Number(p[1]); i++) {
      sectors.push({ start: addr, size, erasable: !!(props & 2), writable: !!(props & 4) });
      addr += size;
    }
  }
  return { name: m[1].trim(), start: parseInt(m[2], 16), end: addr, sectors };
}

export class DfuDevice {
  constructor(device, log = () => {}) {
    this.dev = device;
    this.log = log;
    this.xfer = 2048;
  }

  static supported() {
    return 'usb' in navigator;
  }

  static async find() {
    const known = (await navigator.usb.getDevices()).filter((d) => DFU_FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId));
    return known[0] || null;
  }

  static async request() {
    return navigator.usb.requestDevice({ filters: DFU_FILTERS });
  }

  async open() {
    const d = this.dev;
    await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    let chosen = null;
    for (const iface of d.configuration.interfaces) {
      for (const alt of iface.alternates) {
        if (alt.interfaceClass === 0xfe && alt.interfaceSubclass === 0x01) {
          const isFlash = /internal flash/i.test(alt.interfaceName || '');
          if (!chosen || (isFlash && !chosen.isFlash)) chosen = { iface: iface.interfaceNumber, alt: alt.alternateSetting, name: alt.interfaceName, isFlash };
        }
      }
    }
    if (!chosen) throw new Error('No DFU interface on this device');
    this.iface = chosen.iface;
    await d.claimInterface(this.iface);
    await d.selectAlternateInterface(this.iface, chosen.alt);
    this.layout = parseMemoryLayout(chosen.name);
    this.xfer = (await this.#readTransferSize()) || 2048;
    this.log(`DFU device: ${d.productName || 'STM32 BOOTLOADER'} (${chosen.name || 'no layout string'})`);
    this.log(`Transfer size ${this.xfer} bytes${this.layout ? `, ${this.layout.sectors.length} flash sectors from 0x${this.layout.start.toString(16)}` : ''}`);
    await this.#toIdle();
  }

  async #readTransferSize() {
    try {
      const head = await this.dev.controlTransferIn({ requestType: 'standard', recipient: 'device', request: 6, value: 0x0200, index: 0 }, 4);
      const total = head.data.getUint16(2, true);
      const full = await this.dev.controlTransferIn({ requestType: 'standard', recipient: 'device', request: 6, value: 0x0200, index: 0 }, total);
      const b = new Uint8Array(full.data.buffer);
      for (let i = 0; i < b.length; i += b[i]) {
        if (!b[i]) break;
        if (b[i + 1] === 0x21) return b[i + 5] | (b[i + 6] << 8);
      }
    } catch {}
    return null;
  }

  #out(request, value, data) {
    return this.dev.controlTransferOut({ requestType: 'class', recipient: 'interface', request, value, index: this.iface }, data);
  }

  async #in(request, value, length) {
    const r = await this.dev.controlTransferIn({ requestType: 'class', recipient: 'interface', request, value, index: this.iface }, length);
    if (r.status !== 'ok') throw new Error(`USB transfer ${r.status}`);
    return new Uint8Array(r.data.buffer);
  }

  async status() {
    const d = await this.#in(REQ.GETSTATUS, 0, 6);
    return { status: d[0], poll: d[1] | (d[2] << 8) | (d[3] << 16), state: d[4] };
  }

  async #toIdle() {
    let s = await this.status();
    if (s.state === STATE.dfuERROR) {
      await this.#out(REQ.CLRSTATUS, 0);
      s = await this.status();
    }
    if (s.state !== STATE.dfuIDLE) {
      await this.#out(REQ.ABORT, 0);
      s = await this.status();
    }
    if (s.state !== STATE.dfuIDLE) throw new Error(`Bootloader not idle (state ${s.state})`);
  }

  async #waitDone(timeoutMs = 30000) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const s = await this.status();
      if (s.status !== 0) throw new Error(`DFU error status ${s.status} in state ${s.state}`);
      if (s.state === STATE.dfuDNLOAD_IDLE || s.state === STATE.dfuIDLE || s.state === STATE.dfuMANIFEST) return s;
      if (Date.now() > until) throw new Error('Timed out waiting for bootloader');
      await sleep(Math.max(5, s.poll));
    }
  }

  async #special(bytes, timeout) {
    await this.#out(REQ.DNLOAD, 0, new Uint8Array(bytes));
    await this.#waitDone(timeout);
  }

  #addr(cmd, a) {
    return [cmd, a & 0xff, (a >> 8) & 0xff, (a >> 16) & 0xff, (a >>> 24) & 0xff];
  }

  async massErase() {
    this.log('Mass erase (this can take a while)…');
    await this.#special([0x41], 120000);
  }

  async eraseRange(start, end, onProgress) {
    const sectors = this.layout?.sectors.filter((s) => s.start < end && s.start + s.size > start && s.erasable !== false) ?? [];
    if (!sectors.length) {
      // No layout: erase in 2 KB pages as a fallback.
      for (let a = start; a < end; a += 2048) sectors.push({ start: a, size: 2048 });
    }
    for (let i = 0; i < sectors.length; i++) {
      await this.#special(this.#addr(0x41, sectors[i].start), 10000);
      onProgress((i + 1) / sectors.length);
    }
    this.log(`Erased ${sectors.length} sector${sectors.length > 1 ? 's' : ''}`);
  }

  async write(address, data, onProgress) {
    for (let off = 0; off < data.length; off += this.xfer) {
      await this.#special(this.#addr(0x21, address + off), 5000);
      const chunk = data.subarray(off, Math.min(off + this.xfer, data.length));
      await this.#out(REQ.DNLOAD, 2, chunk);
      await this.#waitDone(5000);
      onProgress(Math.min(1, (off + chunk.length) / data.length));
    }
  }

  async verify(address, data, onProgress) {
    await this.#special(this.#addr(0x21, address), 5000);
    await this.#out(REQ.ABORT, 0);
    for (let off = 0, block = 2; off < data.length; off += this.xfer, block++) {
      const len = Math.min(this.xfer, data.length - off);
      const got = await this.#in(REQ.UPLOAD, block, len);
      for (let i = 0; i < len; i++) {
        if (got[i] !== data[off + i]) throw new Error(`Verify failed at 0x${(address + off + i).toString(16)}`);
      }
      onProgress((off + len) / data.length);
    }
    await this.#out(REQ.ABORT, 0);
  }

  async leave(address) {
    await this.#toIdle();
    await this.#special(this.#addr(0x21, address), 5000);
    try {
      await this.#out(REQ.DNLOAD, 0, new Uint8Array(0));
      await this.status();
    } catch {
      // device resets and disappears: expected
    }
    this.log('Bootloader exited, board is restarting');
  }

  async close() {
    try { await this.dev.close(); } catch {}
  }
}

// Stand-in used in simulator mode or when WebUSB is unavailable.
export class SimDfuDevice {
  constructor(log) {
    this.log = log;
    this.xfer = 2048;
    this.layout = parseMemoryLayout('@Internal Flash  /0x08000000/04*016Kg,01*064Kg,03*128Kg');
  }
  async open() {
    await sleep(300);
    this.log('Simulated DFU device: STM32F722 bootloader (@Internal Flash /0x08000000/04*016Kg,01*064Kg,03*128Kg)');
  }
  async massErase() { await sleep(1500); }
  async eraseRange(start, end, onProgress) {
    const n = this.layout.sectors.filter((s) => s.start < end && s.start + s.size > start).length || 1;
    for (let i = 0; i < n; i++) {
      await sleep(250);
      onProgress((i + 1) / n);
    }
    this.log(`Erased ${n} sectors`);
  }
  async write(address, data, onProgress) {
    for (let off = 0; off < data.length; off += this.xfer) {
      await sleep(4);
      onProgress(Math.min(1, (off + this.xfer) / data.length));
    }
  }
  async verify(address, data, onProgress) {
    for (let off = 0; off < data.length; off += this.xfer * 4) {
      await sleep(3);
      onProgress(Math.min(1, (off + this.xfer * 4) / data.length));
    }
  }
  async leave() {
    await sleep(200);
    this.log('Bootloader exited, board is restarting');
  }
  async close() {}
}
