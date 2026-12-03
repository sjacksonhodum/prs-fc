// Diagnostics for bug reports: versions, browser, the connected board and the
// last few errors. Nothing personal (no logs, positions, settings or file names).
import { fc } from './fc.js';
import { APP_VERSION } from './stats.js';

const errors = [];
const note = (msg) => {
  errors.push(`${new Date().toISOString().slice(11, 19)} ${String(msg).replace(/\s+/g, ' ').slice(0, 200)}`);
  if (errors.length > 20) errors.shift();
};
addEventListener('error', (e) => note(e.message || 'error'));
addEventListener('unhandledrejection', (e) => note(e.reason?.message || e.reason || 'rejection'));

export function diagnostics() {
  const ua = navigator.userAgentData;
  const browser = ua?.brands?.filter((b) => !/Not.?A.?Brand/i.test(b.brand)).map((b) => `${b.brand} ${b.version}`).join(', ') || navigator.userAgent;
  const lines = [
    `Configurator: ${APP_VERSION}`,
    `Browser: ${browser}`,
    `Platform: ${ua?.platform || navigator.platform}`,
    `Web Serial: ${'serial' in navigator ? 'yes' : 'no'}, WebUSB: ${'usb' in navigator ? 'yes' : 'no'}`,
  ];
  if (fc.connected && fc.info) {
    const t = fc.telemetry;
    lines.push(`Connected: ${fc.sim ? 'simulator' : 'USB'}`, `Board: ${fc.info.boardLabel || fc.info.board} (${fc.info.mcu})`, `Firmware: ${fc.info.fw}`, `API: ${fc.info.api}`);
    if (t) lines.push(`Phase: ${t.phase}, flags: 0x${t.flags.toString(16)}, sensors ok: 0x${t.sensOk.toString(16)}/0x${t.sensEnabled.toString(16)}, CPU ${t.cpu}%, loop ${t.loopHz} Hz`);
    lines.push(`Link stats: ${fc.stats.rate} pkt/s, ${fc.stats.errors} errors`);
  } else lines.push('Connected: no');
  if (errors.length) lines.push('', 'Recent errors:', ...errors);
  return lines.join('\n');
}
