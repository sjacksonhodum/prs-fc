import { h, fill } from '../ui/dom.js';
import { panel, field, select, number, textInput, button, pill } from '../ui/components.js';
import { pageHeader, notice } from '../ui/page.js';
import { confirmDialog, toast } from '../ui/toast.js';
import { UART_FUNCTIONS, BAUD_RATES, BOARD_TARGETS, DEFAULT_TARGET, boardTarget, IMU_TYPES, BARO_TYPES, MAG_TYPES, HIGHG_TYPES, BUSES } from '../shared/constants.js';
import { makeDefaults } from '../shared/defaults.js';

const SINGLE = new Set(['serialrx', 'gps', 'vtx_smartaudio', 'vtx_tramp', 'displayport', 'runcam']);
const DEFAULT_BAUD = { serialrx: 420000, gps: 115200, vtx_smartaudio: 4800, vtx_tramp: 9600, mavlink: 57600, lora: 115200, msp: 115200, displayport: 115200, runcam: 115200 };

export default {
  id: 'ports',
  title: 'Ports & sensors',
  icon: 'ports',
  group: 'Hardware',
  section: 'ports',
  mount(root, ctx) {
    const { fc } = ctx;
    const target = BOARD_TARGETS[boardTarget(fc.config.board.target)];

    root.append(pageHeader('Ports & buses', 'UART functions and which bus each sensor chip is on.'));

    // board (single supported target)
    const targetPanel = panel('Board', { sub: target.mcu },
      h('dl', { class: 'kv' },
        h('dt', 'Board'), h('dd', target.label),
        h('dt', 'IMU'), h('dd', `${fc.config.board.sensors.imu.type} on ${target.sensors.imu.bus}`),
        h('dt', 'Barometer'), h('dd', `${target.sensors.baro.type} on ${target.sensors.baro.bus}`),
        h('dt', 'Log flash'), h('dd', 'W25Q128 16 MB on SPI3'),
        h('dt', 'OSD'), h('dd', `${target.sensors.osd} (DJI O3/O4, Vista, Walksnail, HDZero)`),
        h('dt', 'Buzzer / LED'), h('dd', `${target.fixedPins.beeper} / ${target.fixedPins.statusLed}`)),
      h('div', { class: 'row', style: { marginTop: '10px' } },
        button('Reset ports to board defaults', { small: true, onClick: async () => {
          if (!(await confirmDialog({ title: 'Reset UART functions?', body: 'UART functions and sensor buses go back to the Foxeer H743 defaults. Other settings are kept.', confirm: 'Reset' }))) return;
          const d = makeDefaults(DEFAULT_TARGET);
          fc.set('board', { ...fc.config.board, target: DEFAULT_TARGET, sensors: d.board.sensors });
          fc.set('ports', d.ports);
          ctx.rerender();
        } })),
      h('p', { class: 'small muted', style: { marginTop: '10px' } },
        'Pin map from the Foxeer H743 Betaflight target and firmware/include/board.h. The firmware picks the receiver and air-unit UARTs with RX_UART / OSD_UART in firmware/include/config.h.'));

    // UARTs
    const tbody = h('tbody');
    const renderUarts = () => {
      const uarts = fc.config.ports.uarts;
      const counts = {};
      // The radio link is one UART, whatever its protocol: two would leave the FC using only one.
      const LINK = new Set(['lora', 'mavlink', 'serialrx']);
      for (const u of uarts) { const k = LINK.has(u.function) ? 'link' : u.function; counts[k] = (counts[k] || 0) + 1; }
      fill(tbody, ...uarts.map((u, i) => {
        const dup = (SINGLE.has(u.function) && counts[u.function] > 1) || (LINK.has(u.function) && counts.link > 1);
        return h('tr', {},
          h('td', { class: 'mono' }, `UART${u.id}`, target.uartPads?.[u.id] && h('div', { class: 'tiny muted' }, target.uartPads[u.id])),
          h('td', {}, select({ path: `ports.uarts.${i}.function`, options: UART_FUNCTIONS, onChange: (fn) => {
            fc.set(`ports.uarts.${i}.baud`, DEFAULT_BAUD[fn] ?? 115200);
            renderUarts();
          } })),
          h('td', {}, select({ path: `ports.uarts.${i}.baud`, options: BAUD_RATES.map((b) => [b, b.toLocaleString()]), disabled: u.function === 'none' })),
          h('td', {}, dup ? pill('Duplicate', 'err') : u.function === 'msp' ? pill('Configurator', 'neutral') : u.function === 'none' ? '' : pill('Assigned', 'ok')));
      }));
    };
    renderUarts();
    const uartPanel = panel('UARTs', { cls: 'flush', sub: 'USB VCP is always MSP' },
      h('table', { class: 'table' }, h('thead', h('tr', h('th', 'Port'), h('th', 'Function'), h('th', 'Baud'), h('th', ''))), tbody));

    // sensors
    const lock = target.fixed;
    const s = 'board.sensors';
    const sensorsPanel = panel('Sensor hardware', { sub: lock ? 'Fixed by board target' : 'Custom wiring' },
      h('div', { class: 'fields' },
        field('IMU', h('div', { class: 'row' }, select({ path: `${s}.imu.type`, options: IMU_TYPES, disabled: lock }), select({ path: `${s}.imu.bus`, options: BUSES, disabled: lock }))),
        field('IMU sample rate', select({ path: `${s}.imu.rateHz`, options: [[500, '500 Hz'], [1000, '1 kHz'], [2000, '2 kHz'], [4000, '4 kHz']] })),
        field('Accelerometer range', select({ path: `${s}.imu.accRange`, options: [[8, '±8 g'], [16, '±16 g']] }), { help: 'Boost on high-thrust motors can exceed 16 g. Add a high-g accelerometer for those.' }),
        field('Gyro range', select({ path: `${s}.imu.gyroRange`, options: [[1000, '±1000 °/s'], [2000, '±2000 °/s']] })),
        field('High-g accelerometer', h('div', { class: 'row' }, select({ path: `${s}.highg.type`, options: HIGHG_TYPES }), select({ path: `${s}.highg.bus`, options: BUSES }))),
        field('Barometer', h('div', { class: 'row' }, select({ path: `${s}.baro.type`, options: BARO_TYPES, disabled: lock }), select({ path: `${s}.baro.bus`, options: BUSES, disabled: lock }), textInput({ path: `${s}.baro.addr`, mono: true, max: 4 }))),
        field('Baro rate', select({ path: `${s}.baro.rateHz`, options: [[25, '25 Hz'], [50, '50 Hz'], [100, '100 Hz']] })),
        field('Magnetometer', h('div', { class: 'row' }, select({ path: `${s}.mag.type`, options: MAG_TYPES }), select({ path: `${s}.mag.bus`, options: BUSES }))),
        field('Log flash', h('div', { class: 'row' }, select({ path: `${s}.flash.type`, options: ['W25Q128', 'W25N01G', 'none'], disabled: lock }), select({ path: `${s}.flash.bus`, options: BUSES, disabled: lock })))));

    root.append(h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, targetPanel, uartPanel), sensorsPanel));
    ctx.on('config-reset', renderUarts);
    void number;
    void toast;
  },
};
