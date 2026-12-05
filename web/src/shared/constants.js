export const API_VERSION = '1.0';

// MSP v2 command IDs (0x5000 block reserved for PRS-FC).
export const CMD = {
  FC_INFO: 0x5001, // -> JSON {name, fw, api, board, mcu, uid, build, sim}
  TELEMETRY: 0x5002, // -> binary, see telemetry.js
  STREAM_SET: 0x5003, // <- u16 hz (0 = stop)
  GPS_SV: 0x5004, // -> JSON [{id, gnss, cno, used, elev, azim}]
  STATUS: 0x5005, // -> JSON {armingBlockers, vtx, buzzer, home, ...}
  DOWNLINK: 0x5006, // -> JSON {crsf:{slotHz, frames:{kind:{count, rateHz, ageMs, hex}}}, lora:{...}}
  CONFIG_GET: 0x5010, // <- utf8 section ('' = all) -> JSON
  CONFIG_SET: 0x5011, // <- JSON {section, data} -> JSON {ok}
  CONFIG_SAVE: 0x5012, // -> JSON {ok}
  CONFIG_DEFAULTS: 0x5013, // -> JSON {ok}
  COMMAND: 0x5020, // <- JSON {cmd, ...args} -> JSON {ok, msg}
  EVENT: 0x5021, // -> JSON {t, level, code, msg} (unsolicited)
  LOG_LIST: 0x5030, // -> JSON {used, total, logs:[...]}
  LOG_READ: 0x5031, // <- u16 id, u32 offset, u16 len -> bytes
  LOG_ERASE: 0x5032, // <- u16 id (0xffff = all) -> JSON {ok}
  CLI: 0x5040, // <- utf8 line -> utf8 output
  REBOOT: 0x5050, // <- u8 mode (0 normal, 1 DFU bootloader)
  OSD_FONT_WRITE: 0x5060, // <- u8 char code + 54 bytes (MAX7456 format) -> empty. Rejected while armed
  RADIO_BRIDGE: 0x5071, // USB becomes a plain serial link to the rocket radio until BRIDGE_END
  RADIO_PT: 0x5070, // <- bytes to the rocket LoRa radio -> bytes it sent back (Foxeer firmware, LINK_MODE_LORA)
  SIM: 0x50f0, // <- JSON sim control (simulator only)
};

export const PHASES = ['SAFE', 'PAD', 'BOOST', 'COAST', 'APOGEE', 'DROGUE', 'MAIN', 'LANDED'];
export const PHASE = Object.fromEntries(PHASES.map((p, i) => [p, i]));
export const PHASE_LABEL = {
  SAFE: 'Safe',
  PAD: 'On pad',
  BOOST: 'Boost',
  COAST: 'Coast',
  APOGEE: 'Apogee',
  DROGUE: 'Drogue descent',
  MAIN: 'Main descent',
  LANDED: 'Landed',
};

export const FLAG = {
  ARMED: 1,
  FAILSAFE: 2,
  RECORDING: 4,
  LOGGING: 8,
  SIM: 16,
  SYSTEM_IDLE: 32,
  TIMEOUT_WARN: 64,
};

export const SENSORS = [
  { bit: 0, key: 'GYRO', label: 'Gyro' },
  { bit: 1, key: 'ACC', label: 'Accelerometer' },
  { bit: 2, key: 'BARO', label: 'Barometer' },
  { bit: 3, key: 'MAG', label: 'Magnetometer' },
  { bit: 4, key: 'GPS', label: 'GPS' },
  { bit: 5, key: 'RX', label: 'Receiver' },
  { bit: 6, key: 'OSD', label: 'OSD' },
  { bit: 7, key: 'LOG', label: 'Log storage' },
  { bit: 8, key: 'PYRO', label: 'Pyro continuity' },
  { bit: 9, key: 'VTX', label: 'Video TX' },
  { bit: 10, key: 'CAM', label: 'Camera' },
];
export const SENSOR = Object.fromEntries(SENSORS.map((s) => [s.key, 1 << s.bit]));

export const RAIL_STATES = ['off', 'idle', 'on'];
export const MAX_RAILS = 8;
export const MAX_PYRO = 4;
export const MAX_SERVOS = 8;

export const RF_MODES = ['--', '25Hz', '50Hz', '100Hz', '150Hz', '200Hz', '250Hz', '333Hz Full', '500Hz', 'D250', 'F500', 'F1000', 'K1000 Full'];

export const UART_FUNCTIONS = [
  { id: 'none', label: 'Disabled' },
  { id: 'msp', label: 'MSP (configurator)' },
  { id: 'gps', label: 'GPS' },
  { id: 'vtx_smartaudio', label: 'VTX SmartAudio' },
  { id: 'vtx_tramp', label: 'VTX IRC Tramp' },
  { id: 'displayport', label: 'MSP DisplayPort (digital OSD)' },
  { id: 'runcam', label: 'RunCam device protocol' },
  { id: 'lora', label: 'PRS LoRa radio' },
  { id: 'mavlink', label: 'MAVLink radio (ELRS MAVLink mode, SiK)' },
];

export const BAUD_RATES = [4800, 9600, 19200, 38400, 57600, 115200, 230400, 420000, 460800, 921600];

export const IMU_TYPES = ['MPU6000', 'MPU6500', 'MPU9250', 'ICM20601', 'ICM20602', 'ICM20608', 'ICM20689', 'ICM42688P', 'ICM42605', 'ICM42686P', 'IIM42652', 'BMI270', 'BMI160', 'LSM6DSO', 'LSM6DSR', 'LSM6DSL'];
export const BARO_TYPES = ['DPS310', 'SPL06', 'BMP280', 'BMP388', 'BMP390', 'BMP581', 'MS5611', 'MS5607', 'LPS22HB', 'LPS22HH'];
export const MAG_TYPES = ['none', 'QMC5883L', 'HMC5883L', 'IST8310', 'LIS3MDL'];
export const HIGHG_TYPES = ['none', 'ADXL375', 'H3LIS331DL'];
export const BUSES = ['SPI1', 'SPI2', 'SPI3', 'SPI4', 'I2C1', 'I2C2', 'I2C3'];

// Foxeer H743. Pin map mirrors firmware/include/board.h and prs_pins.h; motor
// pads are from the Betaflight FOXEERH743 target.
export const DEFAULT_TARGET = 'FOXEER_H743';
export const BOARD_TARGETS = {
  FOXEER_H743: {
    label: 'Foxeer H743',
    mcu: 'STM32H743VIT6',
    mcuFlashBytes: 2 * 1024 * 1024,
    uarts: [1, 2, 3, 6, 7],
    fixed: true,
    flashBytes: 16 * 1024 * 1024,
    sensors: { imu: { type: 'MPU6000', bus: 'SPI2' }, baro: { type: 'DPS310', bus: 'I2C1' }, osd: 'MSP DisplayPort' },
    // ELRS receiver on the DJI plug (UART7), air unit MSP on T2/R2, GPS on T6/R6.
    // Firmware: RX_UART / OSD_UART in firmware/include/config.h.
    uartDefaults: { 1: 'none', 2: 'displayport', 3: 'none', 6: 'gps', 7: 'lora' },
    uartPads: { 1: 'T1/R1 (PA9/PA10)', 2: 'T2/R2 (PA2/PA3)', 3: 'T3/R3 (PB10/PB11)', 6: 'T6/R6 (PC6/PC7)', 7: 'DJI plug T7/R7 (PE8/PE7)' },
    pins: [],
    motorPads: [['M1', 'PB4', 'TIM3 CH1'], ['M2', 'PB5', 'TIM3 CH2'], ['M3', 'PB0', 'TIM3 CH3'], ['M4', 'PB1', 'TIM3 CH4'], ['M5', 'PD12', 'TIM4 CH1'], ['M6', 'PD13', 'TIM4 CH2'], ['M7', 'PC8', 'TIM8 CH3'], ['M8', 'PC9', 'TIM8 CH4']],
    extraPads: [['LED', 'PA8', 'TIM1 CH1']],
    // Used by the flight core, never assignable: buzzer PD2, status LED PC13.
    fixedPins: { beeper: 'PD2', statusLed: 'PC13', vbat: 'PC3', current: 'PC2' },
  },
};

// Generic firmware: one per MCU; the pins come from the board config on the FC
// (Ports & modules > Board pins). registerBoard() fills these in on connect.
const GENERIC = (mcu, flash) => ({ label: `Base ${mcu}`, mcu, mcuFlashBytes: flash, uarts: [], fixed: true, generic: true,
  flashBytes: 16 * 1024 * 1024, sensors: { imu: { type: 'auto', bus: 'SPI' }, baro: { type: 'auto', bus: 'I2C' }, osd: 'MSP DisplayPort' },
  uartDefaults: {}, uartPads: {}, pins: [], motorPads: [], extraPads: [], fixedPins: {} });
Object.assign(BOARD_TARGETS, {
  GENERIC_F405: GENERIC('STM32F405', 1024 * 1024),
  GENERIC_F411: GENERIC('STM32F411', 512 * 1024),
  GENERIC_F722: GENERIC('STM32F722', 512 * 1024),
  GENERIC_F745: GENERIC('STM32F745', 1024 * 1024),
  GENERIC_H743: GENERIC('STM32H743', 2 * 1024 * 1024),
});

// A generic board's real UARTs, pads and fixed pins, from its board config.
export function registerBoard(target, pins) {
  const t = BOARD_TARGETS[target];
  if (!t?.generic || !pins) return;
  if (pins.name) t.label = pins.name;
  t.uarts = (pins.uarts || []).map((u) => u.id);
  t.uartPads = Object.fromEntries((pins.uarts || []).map((u) => [u.id, `T${u.id}/R${u.id} (${u.tx}/${u.rx})`]));
  t.uartDefaults = pins.gpsUart ? { [pins.gpsUart]: 'gps' } : {};
  t.motorPads = (pins.pads || []).filter((p) => /^M\d/.test(p.name)).map((p) => [p.name, p.pin, 'timer']);
  t.extraPads = (pins.pads || []).filter((p) => !/^M\d/.test(p.name)).map((p) => [p.name, p.pin, 'timer']);
  t.fixedPins = { beeper: pins.beeper || '', statusLed: pins.led || '', vbat: pins.vbat || '', current: pins.curr || '' };
  t.servoPins = t.motorPads.map(([, pin]) => pin);
}

// Configs from older builds may name boards that no longer exist.
export const boardTarget = (t) => (t in BOARD_TARGETS ? t : DEFAULT_TARGET);

// Every assignable pin on a board: motor pads first, then LED/buzzer pads, then
// spare GPIO. Motor pads have a timer, so they can do PWM, servo and NeoPixel.
export function boardPads(target) {
  const t = BOARD_TARGETS[boardTarget(target)];
  const pads = [...(t.motorPads || []), ...(t.extraPads || [])].map(([pad, pin, timer]) => ({ pad, pin, timer, motor: pad.startsWith('M') }));
  const seen = new Set(pads.map((p) => p.pin));
  for (const pin of t.pins || []) if (!seen.has(pin)) { pads.push({ pad: null, pin, timer: null, motor: false }); seen.add(pin); }
  return pads;
}
export const padLabel = (p) => (p.pad ? `${p.pad} · ${p.pin}` : p.pin);
export function pinOptions(target, current, { timerOnly = false } = {}) {
  const pads = boardPads(target).filter((p) => !timerOnly || p.timer);
  const opts = pads.map((p) => [p.pin, padLabel(p)]);
  if (current && !opts.some(([v]) => v === current)) opts.unshift([current, current]);
  return opts;
}
// Back-compat: servo pin presets are the motor pads.
for (const t of Object.values(BOARD_TARGETS)) t.servoPins = (t.motorPads || []).map(([, pin]) => pin);

export const MAX_IO = 8;
export const LED_ROLES = [
  { id: 'off', label: 'Off' },
  { id: 'solid', label: 'Solid colour', color: true },
  { id: 'gps', label: 'GPS status' },
  { id: 'logging', label: 'Logging / recording' },
  { id: 'pyro', label: 'Pyro & sensors' },
  { id: 'heartbeat', label: 'Heartbeat & link' },
  { id: 'phase', label: 'Flight phase' },
  { id: 'battery', label: 'Battery level' },
  { id: 'rail', label: 'Power rail state', param: 'rail' },
  { id: 'input', label: 'GPIO input mirror', param: 'input', color: true },
  { id: 'dvr', label: 'DVR recording' },
];
export const LED_EFFECTS = ['auto', 'solid', 'blink', 'breathe', 'strobe', 'rainbow', 'chase', 'off'];

// Triggers

export const TRIGGER_EVENTS = [
  { id: 'boot', group: 'System', label: 'Power on' },
  { id: 'arm', group: 'System', label: 'Armed' },
  { id: 'disarm', group: 'System', label: 'Disarmed' },
  { id: 'record_start', group: 'Recording', label: 'Recording started' },
  { id: 'record_stop', group: 'Recording', label: 'Recording stopped' },
  { id: 'record_timeout', group: 'Recording', label: 'Recording timeout reached' },
  { id: 'timeout_warning', group: 'Recording', label: 'Timeout warning' },
  { id: 'launch', group: 'Flight', label: 'Launch detected' },
  { id: 'burnout', group: 'Flight', label: 'Motor burnout' },
  { id: 'apogee', group: 'Flight', label: 'Apogee' },
  { id: 'drogue_deploy', group: 'Flight', label: 'Drogue deployed' },
  { id: 'main_deploy', group: 'Flight', label: 'Main deployed' },
  { id: 'landed', group: 'Flight', label: 'Landed' },
  { id: 'alt_above', group: 'Flight', label: 'Altitude above', params: [{ key: 'alt', label: 'Altitude', unit: 'm', default: 100, min: 0, max: 30000, step: 1 }] },
  { id: 'alt_below', group: 'Flight', label: 'Altitude below (descending)', params: [{ key: 'alt', label: 'Altitude', unit: 'm', default: 100, min: 0, max: 30000, step: 1 }] },
  { id: 'vbat_below', group: 'Power', label: 'Battery below', params: [{ key: 'volts', label: 'Voltage', unit: 'V', default: 6.8, min: 0, max: 50, step: 0.1 }] },
  { id: 'rail_change', group: 'Power', label: 'Rail changed state', params: [{ key: 'rail', label: 'Rail', kind: 'rail', default: 1 }, { key: 'state', label: 'To', kind: 'railstate', default: 'off' }] },
  { id: 'rx_lost', group: 'Link', label: 'Receiver link lost' },
  { id: 'rx_restored', group: 'Link', label: 'Receiver link restored' },
  { id: 'aux', group: 'Link', label: 'Switch enters position', params: [{ key: 'channel', label: 'Channel', default: 6, min: 5, max: 16, step: 1 }, { key: 'min', label: 'From', unit: 'us', default: 1700, min: 900, max: 2100, step: 25 }, { key: 'max', label: 'To', unit: 'us', default: 2100, min: 900, max: 2100, step: 25 }] },
  { id: 'aux_off', group: 'Link', label: 'Switch leaves position', params: [{ key: 'channel', label: 'Channel', default: 6, min: 5, max: 16, step: 1 }, { key: 'min', label: 'From', unit: 'us', default: 1700, min: 900, max: 2100, step: 25 }, { key: 'max', label: 'To', unit: 'us', default: 2100, min: 900, max: 2100, step: 25 }] },
  { id: 'gps_fix', group: 'GPS', label: 'GPS fix acquired' },
  { id: 'gps_lost', group: 'GPS', label: 'GPS fix lost' },
  { id: 'log_full', group: 'Logging', label: 'Log storage full' },
  { id: 'dvr_start', group: 'Recording', label: 'DVR started' },
  { id: 'dvr_stop', group: 'Recording', label: 'DVR stopped' },
  { id: 'pin_high', group: 'GPIO', label: 'Input goes high', params: [{ key: 'input', label: 'Input', kind: 'input', default: 1 }] },
  { id: 'pin_low', group: 'GPIO', label: 'Input goes low', params: [{ key: 'input', label: 'Input', kind: 'input', default: 1 }] },
  { id: 'every', group: 'Timer', label: 'Every N seconds (while conditions hold)', params: [{ key: 'seconds', label: 'Every', unit: 's', default: 10, min: 1, max: 3600, step: 1 }] },
];

// "Only if" conditions for the Programmer. All must hold.
export const TRIGGER_CONDITIONS = [
  { id: 'recording', label: 'Recording is', params: [{ key: 'is', kind: 'select', options: ['on', 'off'], default: 'on' }] },
  { id: 'logging', label: 'Logging is', params: [{ key: 'is', kind: 'select', options: ['on', 'off'], default: 'on' }] },
  { id: 'dvr', label: 'DVR is', params: [{ key: 'is', kind: 'select', options: ['on', 'off'], default: 'on' }] },
  { id: 'gps_fix', label: 'GPS fix is', params: [{ key: 'is', kind: 'select', options: ['on', 'off'], default: 'on' }] },
  { id: 'link', label: 'Receiver link is', params: [{ key: 'is', kind: 'select', options: ['up', 'lost'], default: 'up' }] },
  { id: 'system_idle', label: 'System is', params: [{ key: 'is', kind: 'select', options: ['active', 'idle'], default: 'active' }] },
  { id: 'alt_above', label: 'Altitude above', params: [{ key: 'alt', unit: 'm', default: 50, min: 0, max: 30000, step: 1 }] },
  { id: 'alt_below', label: 'Altitude below', params: [{ key: 'alt', unit: 'm', default: 50, min: 0, max: 30000, step: 1 }] },
  { id: 'vbat_above', label: 'Battery above', params: [{ key: 'volts', unit: 'V', default: 7, min: 0, max: 50, step: 0.1 }] },
  { id: 'pin', label: 'Input', params: [{ key: 'input', kind: 'input', default: 1 }, { key: 'level', kind: 'select', options: ['high', 'low'], default: 'high' }] },
  { id: 'rail', label: 'Rail', params: [{ key: 'rail', kind: 'rail', default: 1 }, { key: 'state', kind: 'railstate', default: 'on' }] },
];

export const TRIGGER_ACTIONS = [
  { id: 'wait', label: 'Wait', params: [{ key: 'ms', label: '', unit: 'ms', default: 1000, min: 0, max: 600000, step: 100 }] },
  { id: 'dvr', label: 'DVR', params: [{ key: 'state', label: 'Do', kind: 'select', options: ['start', 'stop', 'toggle'], default: 'start' }] },
  { id: 'gpio', label: 'Set GPIO output', params: [{ key: 'output', label: 'Output', kind: 'output', default: 1 }, { key: 'state', label: 'To', kind: 'select', options: ['on', 'off', 'toggle', 'pulse'], default: 'on' }] },
  { id: 'led', label: 'LED effect', params: [{ key: 'target', label: 'LEDs', kind: 'ledtarget', default: 'all' }, { key: 'effect', label: 'Effect', kind: 'select', options: LED_EFFECTS, default: 'breathe' }, { key: 'color', label: 'Colour', kind: 'color', default: '#ff2000' }, { key: 'seconds', label: 'For', unit: 's (0 = until changed)', default: 0, min: 0, max: 3600, step: 1 }] },
  { id: 'rail', label: 'Set power rail', params: [{ key: 'rail', label: 'Rail', kind: 'rail', default: 1 }, { key: 'state', label: 'State', kind: 'railstate', default: 'idle' }] },
  { id: 'rail_all', label: 'Set all rails', params: [{ key: 'state', label: 'State', kind: 'railstate', default: 'idle' }] },
  { id: 'system_idle', label: 'Enter system idle', params: [] },
  { id: 'system_wake', label: 'Wake from idle', params: [] },
  { id: 'record', label: 'Recording', params: [{ key: 'state', label: 'Do', kind: 'select', options: ['start', 'stop'], default: 'stop' }] },
  { id: 'log', label: 'Logging', params: [{ key: 'state', label: 'Do', kind: 'select', options: ['start', 'stop'], default: 'stop' }] },
  { id: 'log_marker', label: 'Add log marker', params: [{ key: 'text', label: 'Label', kind: 'text', default: 'marker' }] },
  { id: 'vtx', label: 'VTX mode', params: [{ key: 'mode', label: 'Mode', kind: 'select', options: ['pit', 'run'], default: 'pit' }] },
  { id: 'vtx_power', label: 'VTX power', params: [{ key: 'level', label: 'Level', kind: 'select', options: ['0', '1', '2', '3'], default: '0' }] },
  { id: 'buzzer', label: 'Buzzer', params: [{ key: 'pattern', label: 'Pattern', kind: 'select', options: ['beacon', 'short', 'long', 'off'], default: 'beacon' }] },
  { id: 'osd_message', label: 'OSD message', params: [{ key: 'text', label: 'Text', kind: 'text', default: 'NOTICE' }, { key: 'seconds', label: 'For', unit: 's', default: 5, min: 1, max: 60, step: 1 }] },
  { id: 'servo', label: 'Move servo', params: [{ key: 'servo', label: 'Servo', kind: 'servo', default: 1 }, { key: 'us', label: 'To', unit: 'us', default: 2000, min: 500, max: 2500, step: 10 }] },
  { id: 'osd_profile', label: 'Switch OSD profile', params: [{ key: 'profile', label: 'Profile', kind: 'osdprofile', default: 2 }] },
  { id: 'gps_rate', label: 'GPS update rate', params: [{ key: 'hz', label: 'Rate', kind: 'select', options: ['1', '5', '10'], default: '1' }] },
];

// Pyro roles and fire conditions (Recovery tab).
export const PYRO_ROLES = ['drogue', 'main', 'drogue_backup', 'main_backup', 'airstart', 'custom'];
export const PYRO_EVENTS = [
  { id: 'apogee', label: 'Apogee + delay' },
  { id: 'altitude', label: 'Altitude on descent' },
  { id: 'launch_timer', label: 'Time after launch' },
  { id: 'burnout', label: 'Burnout + delay' },
];

export const GNSS = ['GPS', 'SBAS', 'Galileo', 'BeiDou', 'IMES', 'QZSS', 'GLONASS'];
