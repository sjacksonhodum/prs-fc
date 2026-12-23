import { BOARD_TARGETS, DEFAULT_TARGET, boardTarget } from './constants.js';
import { defaultTable } from './vtxtable.js';
import { OSD_SYSTEMS, applyPreset, osdElements, OSD_SAMPLE } from './osd.js';

export const CONFIG_SECTIONS = [
  'board', 'ports', 'receiver', 'flight', 'recovery', 'power', 'recording',
  'triggers', 'osd', 'gps', 'blackbox', 'vtx', 'beeper', 'servos', 'telemetry', 'io', 'leds',
];

function uartsFor(target) {
  const t = BOARD_TARGETS[boardTarget(target)];
  return t.uarts.map((id) => {
    const fn = t.uartDefaults?.[id] ?? (id === 1 ? 'msp' : 'none');
    const baud = { gps: 115200, vtx_smartaudio: 4800, vtx_tramp: 9600, mavlink: 460800, lora: 230400 }[fn] ?? 115200;
    return { id, function: fn, baud };
  });
}

// A partial or older config laid over the board defaults. Objects merge;
// arrays and values from `stored` win. Used for the simulator's saved config
// and for the subset of settings the Foxeer firmware reports over MSP.
export function mergeConfig(stored, target) {
  if (stored?.board?.target && !(stored.board.target in BOARD_TARGETS)) {
    // Saved for a board that is no longer supported: keep the settings but take
    // the board and UART layout from the Foxeer H743 defaults.
    const { board, ports, ...rest } = stored;
    stored = rest;
  }
  const base = makeDefaults(stored?.board?.target || target);
  if (!stored) return base;
  stored = migrate(stored);
  const merge = (a, b) => {
    if (Array.isArray(a) || Array.isArray(b)) return b !== undefined ? b : a;
    if (a && typeof a === 'object' && b && typeof b === 'object') {
      const out = { ...a };
      for (const k of Object.keys(b)) out[k] = merge(a[k], b[k]);
      return out;
    }
    return b !== undefined ? b : a;
  };
  return merge(base, stored);
}

// Configs saved before the ELRS/CRSF link was replaced by MAVLink.
function migrate(c) {
  c = structuredClone(c);
  for (const u of c.ports?.uarts || []) if (u.function === 'serialrx') u.function = 'mavlink';
  if (c.receiver && ['crsf', 'sbus', 'ghst', 'airport'].includes(c.receiver.protocol)) c.receiver.protocol = 'mavlink';
  if (c.telemetry?.crsf) delete c.telemetry.crsf;
  return c;
}

export function makeDefaults(target = DEFAULT_TARGET) {
  target = boardTarget(target);
  const t = BOARD_TARGETS[target];
  // Foxeer H743: M1-M4 belong to the power board (firmware/src/pdb.h; M3 is
  // its pyro line), so no input or DVR trigger defaults to them, matching
  // firmware/src/config_defaults.cpp. M5-M8 the camera / VTX / GPS rails.
  const pad = (i) => t.motorPads[i]?.[1] || '';
  const rails = [
    { id: 1, enabled: true, name: 'Camera', short: 'CAM', pin: t.pins[0] || pad(4), mode: 'switch', activeHigh: true, boot: 'on', idleMode: 'off', idleDuty: 0, standbyPin: '', nominalA: 0.45, idleA: 0, idleOnSystemIdle: true },
    { id: 2, enabled: true, name: 'Video TX', short: 'VTX', pin: t.pins[1] || pad(5), mode: 'switch', activeHigh: true, boot: 'on', idleMode: 'off', idleDuty: 0, standbyPin: '', nominalA: 0.65, idleA: 0, idleOnSystemIdle: true },
    { id: 3, enabled: true, name: 'GPS', short: 'GPS', pin: t.pins[2] || pad(6), mode: 'switch', activeHigh: true, boot: 'on', idleMode: 'standby', idleDuty: 0, standbyPin: t.pins[3] || pad(7), nominalA: 0.05, idleA: 0.01, idleOnSystemIdle: false },
    { id: 4, enabled: true, name: 'LoRa beacon', short: 'BCN', pin: t.pins[4] || pad(1), mode: 'pwm', activeHigh: true, boot: 'off', idleMode: 'pwm', idleDuty: 15, standbyPin: '', nominalA: 0.12, idleA: 0.02, idleOnSystemIdle: false },
  ];

  const pyro = [
    { id: 1, enabled: true, name: 'Drogue', role: 'drogue', event: 'apogee', delayMs: 0, altitudeM: 0, fireMs: 1000, requireArmed: true, minAltM: 30, maxTiltDeg: 0 },
    { id: 2, enabled: true, name: 'Main', role: 'main', event: 'altitude', delayMs: 0, altitudeM: 150, fireMs: 1000, requireArmed: true, minAltM: 0, maxTiltDeg: 0 },
    { id: 3, enabled: false, name: 'Drogue backup', role: 'drogue_backup', event: 'apogee', delayMs: 2000, altitudeM: 0, fireMs: 1000, requireArmed: true, minAltM: 30, maxTiltDeg: 0 },
    { id: 4, enabled: false, name: 'Main backup', role: 'main_backup', event: 'altitude', delayMs: 0, altitudeM: 120, fireMs: 1000, requireArmed: true, minAltM: 0, maxTiltDeg: 0 },
  ];

  const osd = {
    enabled: true,
    mode: 'digital', // Foxeer firmware drives DJI / Walksnail / HDZero over MSP DisplayPort
    analogSystem: 'PAL',
    digitalSystem: 'dji',
    units: 'metric',
    // Profiles are switched in flight by phase, a transmitter switch, or a trigger.
    switching: {
      source: 'phase',
      fixed: 1,
      channel: 10,
      phase: { SAFE: 0, PAD: 0, BOOST: 1, COAST: 1, APOGEE: 1, DROGUE: 2, MAIN: 2, LANDED: 2 },
    },
    profiles: [],
    debugInput: { input: 1, label: 'LED', style: 'text' },
  };
  const els = osdElements(rails);
  const ctx = { units: 'metric', name: 'PRS-1', rails, pyro, cells: 4 };
  osd.profiles = [['Pad', 'pad'], ['Flight', 'flight'], ['Recovery', 'recovery']].map(([name, preset]) => ({
    name,
    preset,
    layouts: {
      analog: applyPreset(preset, OSD_SYSTEMS.analog[0], els, OSD_SAMPLE, ctx),
      digital: applyPreset(preset, OSD_SYSTEMS.digital[0], els, OSD_SAMPLE, ctx),
    },
  }));

  return {
    board: {
      target,
      name: 'PRS-1',
      orientation: { roll: 0, pitch: 0, yaw: 0 },
      sensors: {
        imu: { type: t.sensors?.imu.type ?? 'ICM42688P', bus: t.sensors?.imu.bus ?? 'SPI1', rateHz: 1000, accRange: 16, gyroRange: 2000 },
        highg: { type: 'none', bus: 'SPI2' },
        baro: { type: t.sensors?.baro.type ?? 'DPS310', bus: t.sensors?.baro.bus ?? 'I2C1', addr: '0x76', rateHz: 50 },
        mag: { type: 'none', bus: 'I2C1' },
        flash: { type: 'W25Q128', bus: 'SPI3' },
      },
      accTrim: { x: 0, y: 0, z: 0 },
    },
    ports: { uarts: uartsFor(target) },
    receiver: {
      protocol: 'lora',
      findMeChannel: 0,
      channelMap: 'AETR',
      failsafeMs: 1000,
      // Arming stays a dedicated switch (safety). Every other switch is a program.
      arm: { channel: 5, min: 1700, max: 2100 },
    },
    flight: {
      launchAccelG: 3.0,
      launchHoldMs: 100,
      launchAltM: 15,
      burnoutAccelG: 0.0,
      apogeeLockoutMs: 4000,
      apogeeMethod: 'baro',
      apogeeSamples: 5,
      landedVelMs: 1.0,
      landedHoldS: 5,
      groundRef: 'arm',
      disarmInFlight: false,
    },
    recovery: { pyro, testFireAllowed: false, dryRun: false },
    power: {
      cells: 4, // Foxeer H743 is rated 4-8S
      chemistry: 'lipo',
      capacityMah: 1000,
      vbatScale: 110,
      currentScale: 400,
      currentSensor: true,
      warnCell: 3.5,
      critCell: 3.3,
      rails,
    },
    recording: {
      method: 'rail',
      railId: 1,
      pin: '', // GPIO record trigger: pick a free pad on Pin I/O (all motor pads have defaults)
      pulseMs: 400,
      runcamUart: 0,
      timeout: { enabled: true, durationS: 300, from: 'record_start', warnS: 30, onTimeout: 'stop' },
      // RunCam-style DVR H/L trigger:
      // float = idle, pull low for pulseMs = toggle record, minGapMs between pulses.
      dvr: { enabled: false, pin: '', drive: 'open_drain', pulseMs: 1000, minGapMs: 1200, logLeadMs: 3000, statusInput: 0, autoResync: true },
    },
    triggers: defaultPrograms(),
    osd,
    gps: {
      protocol: 'ubx',
      baud: 115200,
      autoConfig: true,
      rateHz: 10,
      dynamicModel: 'airborne4g',
      constellations: { gps: true, galileo: true, glonass: true, beidou: false, sbas: true },
      minSats: 6,
      homeOnArm: true,
    },
    blackbox: {
      enabled: true,
      device: 'flash',
      startOn: 'arm',
      stopOn: 'landed',
      stopDelayS: 10,
      preTriggerS: 2,
      ratePadHz: 10,
      rateFlightHz: 100,
      rateDescentHz: 20,
      fields: { attitude: true, gyro: true, acc: true, baro: true, gps: true, power: true, rx: true, rails: true, io: true },
      whenFull: 'stop',
    },
    vtx: { protocol: 'none', enabled: true, band: 'R', channel: 1, power: 0, table: defaultTable() },
    beeper: { enabled: true, pin: t.fixedPins?.beeper || '', type: 'active', inverted: false }, // Foxeer: PD2, active high
    io: {
      // Motor pads and spare pins used as plain GPIO.
      outputs: [
        { id: 1, enabled: false, name: 'Fan', pin: '', mode: 'switch', activeHigh: true, openDrain: false, boot: 'off', pulseMs: 500, duty: 50, freqHz: 1000 },
      ],
      inputs: [
        { id: 1, enabled: false, name: 'Camera status LED', pin: '', pull: 'down', invert: false, stretchMs: 40 },
      ],
    },
    leds: {
      // Off on the Foxeer H743, matching firmware/src/config_defaults.cpp: the
      // bit-banged NeoPixel driver drops ELRS receiver bytes at 420 kbaud.
      enabled: false,
      pin: (t.extraPads || []).find((p) => p[0] === 'LED')?.[1] || '',
      count: 4,
      order: 'GRB',
      brightness: 45,
      fade: true,
      pixels: [{ role: 'gps', color: '#ffffff' }, { role: 'logging', color: '#ffffff' }, { role: 'pyro', color: '#ffffff' }, { role: 'heartbeat', color: '#ffffff' }],
    },
    servos: {
      rateHz: 50,
      activeWhen: 'always',
      outputs: [1, 2, 3, 4].map((id) => ({
        // No servos by default (the Foxeer firmware has none; its M1/M2 pads drive the power board)
        id, enabled: false, name: id === 1 ? 'Deploy latch' : `Servo ${id}`,
        pin: (t.servoPins || [])[id - 1] || '',
        min: 1000, center: 1500, max: 2000, reverse: false,
        mode: id === 1 ? 'event' : 'rc',
        channel: 8 + id,
        event: 'apogee', before: 1000, after: 2000,
        axis: 'roll', gain: 2,
      })),
    },
    telemetry: {
      mavlink: { enabled: false, bytesPerSec: 1500 },
      lora: {
        enabled: false, freqMHz: 915, sf: 8, bwKHz: 500, cr: 5, powerDbm: 22,
        rateHz: 1, landedRateHz: 0.2, callsign: '', key: 0,
        fields: { alt: true, vspeed: true, maxAlt: true, gps: true, vbat: true, rails: true, pyro: true, tFlight: false },
      },
    },
  };
}

// Built-in behaviours are ordinary programs, so the Programmer is the one place
// that decides what happens when. `builtin` marks them for "restore defaults".
const A = (type, params = {}) => ({ type, params });
const SW = (ch) => ({ channel: ch, min: 1700, max: 2100 });
export function defaultPrograms() {
  let id = 0;
  const P = (group, name, event, actions, o = {}) => ({
    id: ++id, builtin: true, group, enabled: o.enabled ?? true, once: o.once ?? false, name,
    event: { type: event, params: o.params || {} }, delayMs: o.delayMs || 0,
    conditions: { phases: o.phases || [], armed: 'any', all: [] }, actions,
  });
  return [
    P('Recording', 'Start recording when armed', 'arm', [A('record', { state: 'start' })]),
    P('Recording', 'Stop recording when disarmed', 'disarm', [A('record', { state: 'stop' })]),
    P('Recording', 'Stop recording 30 s after landing', 'landed', [A('record', { state: 'stop' })], { delayMs: 30000, once: true }),
    P('Recording', 'Idle camera when recording ends', 'record_stop', [A('rail', { rail: 1, state: 'idle' })], { delayMs: 5000 }),
    P('Recording', 'Timeout: idle VTX and notify', 'record_timeout', [A('osd_message', { text: 'REC TIMEOUT', seconds: 5 }), A('rail', { rail: 2, state: 'idle' })]),
    P('DVR', 'DVR starts with recording', 'record_start', [A('dvr', { state: 'start' })]),
    P('DVR', 'DVR stops with recording', 'record_stop', [A('dvr', { state: 'stop' })]),
    P('Switches', 'AUX2 high: start recording', 'aux', [A('record', { state: 'start' })], { params: SW(6) }),
    P('Switches', 'AUX2 low: stop recording', 'aux_off', [A('record', { state: 'stop' })], { params: SW(6) }),
    P('Switches', 'AUX3 high: system idle', 'aux', [A('system_idle')], { params: SW(7) }),
    P('Switches', 'AUX3 low: wake system', 'aux_off', [A('system_wake')], { params: SW(7) }),
    P('Switches', 'AUX4 high: locator beeper', 'aux', [A('buzzer', { pattern: 'beacon' })], { params: SW(8) }),
    P('Switches', 'AUX4 low: beeper off', 'aux_off', [A('buzzer', { pattern: 'off' })], { params: SW(8) }),
    P('Power', 'Wake everything on arm', 'arm', [A('system_wake'), A('rail_all', { state: 'on' }), A('vtx', { mode: 'run' })]),
    P('Power', 'VTX pit mode at power on', 'boot', [A('vtx', { mode: 'pit' })]),
    P('Power', 'Low battery saver', 'vbat_below', [A('system_idle'), A('gps_rate', { hz: '1' }), A('led', { target: 'all', effect: 'blink', color: '#ff7800', seconds: 0 })], { params: { volts: 13.8 }, delayMs: 3000, once: true, phases: ['SAFE', 'PAD', 'LANDED'] }),
    P('Recovery', 'Landed: VTX to pit, beacon on', 'landed', [A('vtx', { mode: 'pit' }), A('rail', { rail: 4, state: 'on' }), A('buzzer', { pattern: 'beacon' })], { delayMs: 20000, once: true }),
    P('Recovery', 'Link lost on ground: beacon', 'rx_lost', [A('buzzer', { pattern: 'beacon' })], { delayMs: 10000, phases: ['LANDED'], enabled: false }),
    P('Beeper', 'Beep when armed', 'arm', [A('buzzer', { pattern: 'short' }), A('wait', { ms: 300 }), A('buzzer', { pattern: 'off' })]),
    P('LEDs', 'Armed: LEDs blink red', 'arm', [A('led', { target: 'all', effect: 'blink', color: '#ff0000', seconds: 0 })]),
    P('LEDs', 'Launch: LEDs back to status', 'launch', [A('led', { target: 'all', effect: 'auto' })]),
    P('LEDs', 'Disarmed: LEDs back to status', 'disarm', [A('led', { target: 'all', effect: 'auto' })]),
    P('LEDs', 'Landed: LEDs strobe white', 'landed', [A('led', { target: 'all', effect: 'strobe', color: '#ffffff', seconds: 0 })]),
  ];
}

export const DEFAULTS = makeDefaults();

export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (o[keys[i]] == null) o[keys[i]] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    o = o[keys[i]];
  }
  o[keys.at(-1)] = value;
}

// Flatten to "a.b.c" -> value pairs (used by CLI diff/dump).
export function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, p, out);
    else out[p] = v;
  }
  return out;
}
