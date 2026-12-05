// Betaflight board description -> PRS-FC board pins (firmware/src/boardcfg.h).
// Reads either the CLI output (`diff all` / `dump`: resource, set and serial
// lines) or a Betaflight 4.5 unified target config.h.

export const PIN_KEYS = ['imuSck', 'imuMiso', 'imuMosi', 'imuCs', 'baroSda', 'baroScl', 'flashSck', 'flashMiso', 'flashMosi', 'flashCs',
  'osdSck', 'osdMiso', 'osdMosi', 'osdCs', 'beeper', 'led', 'vbat', 'curr'];
export const ALIGNS = ['Board default', 'CW0', 'CW90', 'CW180', 'CW270', 'CW0 flip', 'CW90 flip', 'CW180 flip', 'CW270 flip'];
const ALIGN_BY_NAME = { CW0: 1, CW90: 2, CW180: 3, CW270: 4, CW0FLIP: 5, CW90FLIP: 6, CW180FLIP: 7, CW270FLIP: 8 };
// Barometer choices (firmware boardcfg::BARO_NAMES); 'auto' detects.
export const BAROS = [['auto', 'Detect'], ['DPS310', 'DPS310 / SPL06'], ['BMP280', 'BMP280 / BME280'], ['BMP388', 'BMP388 / BMP390'],
  ['BMP581', 'BMP581 / BMP585'], ['MS5611', 'MS5611 / MS5607'], ['LPS22', 'LPS22HB / LPS22HH']];
// Betaflight baro name -> ours (LPS22DF and QMP6988 aren't supported: detect).
export function baroFromBetaflight(v) {
  const s = String(v).toUpperCase();
  if (/BMP2[89]0|BME280/.test(s)) return 'BMP280';
  if (/DPS310|SPL06/.test(s)) return 'DPS310';
  if (/BMP3[89]\d/.test(s)) return 'BMP388';
  if (/BMP58\d/.test(s)) return 'BMP581';
  if (/MS56\d\d/.test(s)) return 'MS5611';
  if (/LPS22(HB|HH)/.test(s)) return 'LPS22';
  return 'auto';
}
export const MCUS = { STM32F405: 'GENERIC_F405', STM32F411: 'GENERIC_F411', STM32F722: 'GENERIC_F722', STM32F745: 'GENERIC_F745', STM32H743: 'GENERIC_H743' };

export function emptyPins() {
  const p = { id: '', name: '', imuAlign: 0, baroType: 'auto', beeperInverted: false, ledInverted: true, vbatScale: 110, gpsUart: 0, uarts: [], pads: [] };
  for (const k of PIN_KEYS) p[k] = null;
  return p;
}

// "A04", "PA4", "pa04" -> "PA4"; "NONE" -> null
export function normPin(s) {
  const m = /^P?([A-K])0*(\d{1,2})$/i.exec(String(s || '').trim());
  if (!m || +m[2] > 15) return null;
  return `P${m[1].toUpperCase()}${+m[2]}`;
}

function mcuOf(text) {
  const m = /STM32(F405|F411|F722|F745|F7X2|H743)/i.exec(text);
  if (!m) return null;
  return m[1].toUpperCase() === 'F7X2' ? 'STM32F722' : `STM32${m[1].toUpperCase()}`;
}

// Returns { pins, mcu, found: [what was recognised], missing: [what wasn't] }.
export function parseBetaflight(text) {
  const pins = emptyPins();
  const spi = {}, i2c = {}, uartTx = {}, uartRx = {}, motors = [];
  const baros = new Set();   // config.h: every baro the board may have
  let gyroBus = null, flashBus = null, osdBus = null, baroBus = null, ledStrip = null, mcu = mcuOf(text);
  const found = new Set();

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    let m;
    // --- CLI: resource <NAME> <index> <pin>
    if ((m = /^resource\s+(\w+)\s+(\d+)\s+(\w+)/i.exec(line))) {
      const [, name, idxS, pinS] = m;
      const idx = +idxS, pin = normPin(pinS);
      if (!pin) continue;
      switch (name.toUpperCase()) {
        case 'BEEPER': pins.beeper = pin; break;
        case 'MOTOR': motors[idx - 1] = pin; break;
        case 'LED': if (idx === 1) pins.led = pin; break;
        case 'LED_STRIP': ledStrip = pin; break;
        case 'SERIAL_TX': uartTx[idx] = pin; break;
        case 'SERIAL_RX': uartRx[idx] = pin; break;
        case 'SPI_SCK': (spi[idx] ||= {}).sck = pin; break;
        case 'SPI_SDI': case 'SPI_MISO': (spi[idx] ||= {}).miso = pin; break;
        case 'SPI_SDO': case 'SPI_MOSI': (spi[idx] ||= {}).mosi = pin; break;
        case 'I2C_SCL': (i2c[idx] ||= {}).scl = pin; break;
        case 'I2C_SDA': (i2c[idx] ||= {}).sda = pin; break;
        case 'ADC_BATT': pins.vbat = pin; break;
        case 'ADC_CURR': pins.curr = pin; break;
        case 'OSD_CS': pins.osdCs = pin; break;
        case 'GYRO_CS': if (idx === 1) pins.imuCs = pin; break;
        case 'FLASH_CS': pins.flashCs = pin; break;
        default: break;
      }
      continue;
    }
    // --- CLI: set <name> = <value>
    if ((m = /^set\s+(\w+)\s*=\s*(\S+)/i.exec(line))) {
      const [, k, v] = m;
      const key = k.toLowerCase();
      if (key === 'gyro_1_spibus' || key === 'gyro_spi_bus') gyroBus = +v;
      else if (key === 'flash_spi_bus') flashBus = +v;
      else if (key === 'max7456_spi_bus') osdBus = +v;
      else if (key === 'baro_i2c_device') baroBus = +v;
      else if (key === 'baro_hardware') pins.baroType = baroFromBetaflight(v);
      else if (key === 'gyro_1_sensor_align' || key === 'align_gyro') pins.imuAlign = ALIGN_BY_NAME[v.toUpperCase().replace(/_?DEG/, '').replace(/_/g, '')] ?? 0;
      else if (key === 'vbat_scale') pins.vbatScale = +v;
      else if (key === 'beeper_inversion') pins.beeperInverted = /^on$/i.test(v);
      continue;
    }
    // --- CLI: serial <port> <function mask> ...  (GPS = 2)
    if ((m = /^serial\s+(\d+)\s+(\d+)/i.exec(line))) {
      const port = +m[1], mask = +m[2];
      if (port < 20 && (mask & 2)) pins.gpsUart = port + 1;
      continue;
    }
    // --- CLI header: # board: manufacturer_id: SPBE, board_name: SPEEDYBEEF405V4
    if ((m = /board_name:\s*(\w+)/i.exec(line))) { pins.id = m[1].toUpperCase(); continue; }
    // --- config.h
    if ((m = /^#define\s+(\w+)(?:\s+(.+?))?\s*(?:\/\/.*)?$/.exec(line))) {
      const [, name, valRaw = ''] = m;
      const val = valRaw.replace(/[()]/g, '').trim();
      const pin = normPin(val);
      let mm;
      if (name === 'BOARD_NAME') pins.id = val.toUpperCase();
      else if (name === 'FC_TARGET_MCU') mcu = mcuOf(val) || mcu;
      else if (name === 'BEEPER_PIN') pins.beeper = pin;
      else if (name === 'BEEPER_INVERTED') pins.beeperInverted = true;
      else if (name === 'LED0_PIN') pins.led = pin;
      else if (name === 'LED_STRIP_PIN') ledStrip = pin;
      else if ((mm = /^MOTOR(\d+)_PIN$/.exec(name))) motors[+mm[1] - 1] = pin;
      else if ((mm = /^UART(\d+)_TX_PIN$/.exec(name))) uartTx[+mm[1]] = pin;
      else if ((mm = /^UART(\d+)_RX_PIN$/.exec(name))) uartRx[+mm[1]] = pin;
      else if ((mm = /^SPI(\d+)_(SCK|SDI|SDO|MISO|MOSI)_PIN$/.exec(name))) {
        const s = (spi[+mm[1]] ||= {});
        if (mm[2] === 'SCK') s.sck = pin; else if (mm[2] === 'SDI' || mm[2] === 'MISO') s.miso = pin; else s.mosi = pin;
      } else if ((mm = /^I2C(\d+)_(SCL|SDA)_PIN$/.exec(name))) (i2c[+mm[1]] ||= {})[mm[2].toLowerCase()] = pin;
      else if (name === 'GYRO_1_CS_PIN') pins.imuCs = pin;
      else if (name === 'GYRO_1_SPI_INSTANCE') gyroBus = +(/SPI(\d)/.exec(val)?.[1]) || null;
      else if (name === 'GYRO_1_ALIGN') pins.imuAlign = ALIGN_BY_NAME[val.toUpperCase().replace(/_?DEG/, '').replace(/_/g, '')] ?? 0;
      else if (name === 'FLASH_CS_PIN') pins.flashCs = pin;
      else if (name === 'FLASH_SPI_INSTANCE') flashBus = +(/SPI(\d)/.exec(val)?.[1]) || null;
      else if (name === 'MAX7456_SPI_CS_PIN') pins.osdCs = pin;
      else if (name === 'MAX7456_SPI_INSTANCE') osdBus = +(/SPI(\d)/.exec(val)?.[1]) || null;
      else if (name === 'BARO_I2C_INSTANCE') baroBus = +(/I2CDEV_(\d)/.exec(val)?.[1]) || null;
      else if ((mm = /^USE_BARO_(\w+)$/.exec(name))) baros.add(baroFromBetaflight(mm[1]));
      else if (name === 'ADC_VBAT_PIN') pins.vbat = pin;
      else if (name === 'ADC_CURR_PIN') pins.curr = pin;
      else if (name === 'DEFAULT_VOLTAGE_METER_SCALE') pins.vbatScale = +val || pins.vbatScale;
      else if (name === 'GPS_UART') pins.gpsUart = (+(/USART?(\d)/.exec(val)?.[1])) || pins.gpsUart;
    }
  }

  // One possible baro: use it. Several (boards ship with different ones): detect.
  if (baros.size) pins.baroType = baros.size === 1 ? [...baros][0] : 'auto';
  const bus = (n, prefix) => (n && spi[n] ? spi[n] : null);
  const g = bus(gyroBus) || (pins.imuCs && spi[1]) || null;
  if (g) Object.assign(pins, { imuSck: g.sck, imuMiso: g.miso, imuMosi: g.mosi });
  const f = bus(flashBus);
  if (f) Object.assign(pins, { flashSck: f.sck, flashMiso: f.miso, flashMosi: f.mosi });
  const o = bus(osdBus);
  if (o) Object.assign(pins, { osdSck: o.sck, osdMiso: o.miso, osdMosi: o.mosi });
  const b = (baroBus && i2c[baroBus]) || i2c[1] || Object.values(i2c)[0];
  if (b) Object.assign(pins, { baroSda: b.sda, baroScl: b.scl });
  for (const id of Object.keys({ ...uartTx, ...uartRx }).map(Number).sort((a, c) => a - c)) {
    if (id >= 1 && id <= 8 && uartTx[id] && uartRx[id]) pins.uarts.push({ id, rx: uartRx[id], tx: uartTx[id] });
  }
  motors.forEach((pin, i) => pin && pins.pads.length < 9 && pins.pads.push({ name: `M${i + 1}`, pin }));
  if (ledStrip && pins.pads.length < 10) pins.pads.push({ name: 'LED', pin: ledStrip });
  if (pins.id && !pins.name) pins.name = pins.id.replace(/_/g, ' ');

  const check = { IMU: pins.imuCs && pins.imuSck, Barometer: pins.baroSda, 'Log flash': pins.flashCs && pins.flashSck, 'Analog OSD': pins.osdCs && pins.osdSck, Beeper: pins.beeper, 'Battery ADC': pins.vbat, UARTs: pins.uarts.length, GPS: pins.gpsUart, 'Motor pads': pins.pads.length };
  for (const [k, ok] of Object.entries(check)) if (ok) found.add(k);
  return { pins, mcu, found: [...found], missing: Object.keys(check).filter((k) => !found.has(k)) };
}

// Problems a board config would hit on the FC, in plain words.
export function lintPins(p) {
  const issues = [];
  const used = {};
  const claim = (pin, who) => { if (pin) (used[pin] ||= []).push(who); };
  for (const k of PIN_KEYS) claim(p[k], k);
  for (const u of p.uarts) { claim(u.rx, `UART${u.id} RX`); claim(u.tx, `UART${u.id} TX`); }
  for (const pd of p.pads) claim(pd.pin, `pad ${pd.name}`);
  const shared = new Set(['imuSck', 'imuMiso', 'imuMosi', 'flashSck', 'flashMiso', 'flashMosi', 'osdSck', 'osdMiso', 'osdMosi']);
  for (const [pin, who] of Object.entries(used)) {
    const distinct = who.filter((w) => !shared.has(w));
    if (distinct.length > 1) issues.push(`${pin} is used by ${distinct.join(' and ')}`);
  }
  if (!p.id) issues.push('Give the board an id (its target name, e.g. SPEEDYBEEF405V4)');
  if (!p.imuCs) issues.push('No IMU chip select: the flight computer needs its IMU');
  if (p.imuCs && !(p.imuSck && p.imuMiso && p.imuMosi)) issues.push('The IMU needs SCK, MISO and MOSI too');
  if (!p.baroSda) issues.push('No barometer: altitude, launch and apogee detection need it');
  if (!p.flashCs) issues.push('No log flash: flights will not be logged');
  if (p.gpsUart && !p.uarts.some((u) => u.id === p.gpsUart)) issues.push(`The GPS is on UART${p.gpsUart}, which has no pins`);
  if (!p.uarts.some((u) => u.id !== p.gpsUart)) issues.push('No UART left for the radio link');
  return issues;
}
