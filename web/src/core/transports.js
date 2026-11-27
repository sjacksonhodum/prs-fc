// Byte transports. Both expose: open(), close(), write(bytes), onData(cb), onClose(cb).

export class SerialTransport {
  constructor(port) {
    this.port = port;
    this.kind = 'serial';
    this.dataCb = () => {};
    this.closeCb = () => {};
    this.bytesIn = 0;
    this.bytesOut = 0;
  }

  static supported() {
    return 'serial' in navigator;
  }

  static async request() {
    const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x0483 }, { usbVendorId: 0x10c4 }, { usbVendorId: 0x1a86 }, { usbVendorId: 0x0403 }] }).catch(async (e) => {
      if (e.name === 'NotFoundError') throw e;
      return navigator.serial.requestPort();
    });
    return new SerialTransport(port);
  }

  get label() {
    const i = this.port.getInfo?.() || {};
    return i.usbVendorId ? `USB ${i.usbVendorId.toString(16).padStart(4, '0')}:${(i.usbProductId || 0).toString(16).padStart(4, '0')}` : 'Serial';
  }

  async open(baudRate = 115200) {
    await this.port.open({ baudRate, bufferSize: 65536 });
    this.writer = this.port.writable.getWriter();
    this.closed = false;
    this.#readLoop();
    navigator.serial.addEventListener('disconnect', this.#onDisconnect);
  }

  #onDisconnect = (e) => {
    if (e.target === this.port) this.close();
  };

  async #readLoop() {
    while (!this.closed && this.port.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          this.bytesIn += value.length;
          this.dataCb(value);
        }
      } catch {
        break;
      } finally {
        this.reader.releaseLock();
      }
    }
    if (!this.closed) this.close();
  }

  async write(bytes) {
    if (this.closed) return;
    this.bytesOut += bytes.length;
    await this.writer.write(bytes);
  }

  onData(cb) { this.dataCb = cb; }
  onClose(cb) { this.closeCb = cb; }

  async close() {
    if (this.closed) return;
    this.closed = true;
    navigator.serial.removeEventListener('disconnect', this.#onDisconnect);
    try { await this.reader?.cancel(); } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.port.close(); } catch {}
    this.closeCb();
  }
}

const SIM_STORAGE_KEY = 'prs.sim.config';

export class SimTransport {
  constructor() {
    this.kind = 'sim';
    this.label = 'Simulator';
    this.dataCb = () => {};
    this.closeCb = () => {};
    this.bytesIn = 0;
    this.bytesOut = 0;
    this.rebootDfu = false;
  }

  async open() {
    this.worker = new Worker(new URL('../sim/worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'data') {
        this.bytesIn += m.bytes.length;
        this.dataCb(m.bytes);
      } else if (m.type === 'persist') {
        localStorage.setItem(SIM_STORAGE_KEY, JSON.stringify(m.config));
      } else if (m.type === 'reboot') {
        this.rebootDfu = m.dfu;
        this.close();
      }
    };
    let config = null;
    try { config = JSON.parse(localStorage.getItem(SIM_STORAGE_KEY)); } catch {}
    this.worker.postMessage({ type: 'init', config });
    this.closed = false;
  }

  async write(bytes) {
    if (this.closed) return;
    this.bytesOut += bytes.length;
    this.worker.postMessage({ type: 'data', bytes });
  }

  onData(cb) { this.dataCb = cb; }
  onClose(cb) { this.closeCb = cb; }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.worker.postMessage({ type: 'close' });
    setTimeout(() => this.worker.terminate(), 50);
    this.closeCb();
  }

  static resetStorage() {
    localStorage.removeItem(SIM_STORAGE_KEY);
  }
}
