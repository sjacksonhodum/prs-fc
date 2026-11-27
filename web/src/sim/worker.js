import { FcSim } from './fc-sim.js';

let sim = null;
let timer = null;
let last = 0;

function loop() {
  const now = performance.now();
  let dt = Math.min(now - last, 100);
  last = now;
  while (dt > 0) {
    const step = Math.min(dt, 10);
    sim.tick(step);
    dt -= step;
  }
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    sim = new FcSim({
      config: m.config,
      send: (bytes) => self.postMessage({ type: 'data', bytes }, [bytes.buffer]),
      onPersist: (config) => self.postMessage({ type: 'persist', config }),
      onReboot: (dfu) => self.postMessage({ type: 'reboot', dfu }),
    });
    last = performance.now();
    timer = setInterval(loop, 10);
  } else if (m.type === 'data' && sim) {
    sim.receive(m.bytes);
  } else if (m.type === 'close') {
    clearInterval(timer);
    self.close();
  }
};
