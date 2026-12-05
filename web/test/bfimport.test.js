import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBetaflight, lintPins, normPin } from '../src/shared/bfimport.js';

const DIFF = `# version
# Betaflight / STM32F405 (S405) 4.5.1 Nov 20 2024 / 12:00:00 (77d01ba3b) MSP API: 1.46
# config rev: 0f6e3d3
# board: manufacturer_id: TEST, board_name: TESTF405
resource BEEPER 1 C15
resource MOTOR 1 B06
resource MOTOR 2 B07
resource LED_STRIP 1 A08
resource SERIAL_TX 1 A09
resource SERIAL_TX 6 C06
resource SERIAL_RX 1 A10
resource SERIAL_RX 6 C07
resource LED 1 C13
resource SPI_SCK 1 A05
resource SPI_SCK 3 C10
resource SPI_SDI 1 A06
resource SPI_SDI 3 C11
resource SPI_SDO 1 A07
resource SPI_SDO 3 C12
resource I2C_SCL 1 B08
resource I2C_SDA 1 B09
resource ADC_BATT 1 C00
resource FLASH_CS 1 A14
resource GYRO_CS 1 A04
set gyro_1_spibus = 1
set gyro_1_sensor_align = CW270
set flash_spi_bus = 3
set baro_hardware = BMP280
set vbat_scale = 160
set beeper_inversion = ON
serial 5 2 115200 57600 0 115200`;

const CONFIG_H = `#define FC_TARGET_MCU     STM32F7X2
#define BOARD_NAME        TESTF722
#define USE_BARO_DPS310
#define BEEPER_PIN        PC13
#define MOTOR1_PIN        PB0
#define UART1_TX_PIN      PA9
#define UART1_RX_PIN      PA10
#define UART3_TX_PIN      PB10
#define UART3_RX_PIN      PB11
#define SPI1_SCK_PIN      PA5
#define SPI1_SDI_PIN      PA6
#define SPI1_SDO_PIN      PA7
#define SPI2_SCK_PIN      PB13
#define SPI2_SDI_PIN      PB14
#define SPI2_SDO_PIN      PB15
#define I2C1_SCL_PIN      PB8
#define I2C1_SDA_PIN      PB9
#define GYRO_1_CS_PIN     PA4
#define GYRO_1_SPI_INSTANCE SPI1
#define GYRO_1_ALIGN      CW180_DEG_FLIP
#define MAX7456_SPI_CS_PIN PB12
#define MAX7456_SPI_INSTANCE SPI2
#define ADC_VBAT_PIN      PC1
#define DEFAULT_VOLTAGE_METER_SCALE 109`;

test('pin names', () => {
  assert.deepEqual(['A04', 'pa4', 'PC13', 'NONE', 'A16'].map(normPin), ['PA4', 'PA4', 'PC13', null, null]);
});

test('Betaflight CLI dump -> board pins', () => {
  const { pins, mcu, missing } = parseBetaflight(DIFF);
  assert.equal(mcu, 'STM32F405');
  assert.equal(pins.id, 'TESTF405');
  assert.deepEqual([pins.imuSck, pins.imuMiso, pins.imuMosi, pins.imuCs, pins.imuAlign], ['PA5', 'PA6', 'PA7', 'PA4', 4]);
  assert.deepEqual([pins.flashSck, pins.flashCs], ['PC10', 'PA14']);
  assert.deepEqual([pins.baroSda, pins.baroScl, pins.baroType], ['PB9', 'PB8', 'BMP280']);
  assert.deepEqual([pins.beeper, pins.beeperInverted, pins.led, pins.vbat, pins.vbatScale], ['PC15', true, 'PC13', 'PC0', 160]);
  assert.deepEqual(pins.uarts, [{ id: 1, rx: 'PA10', tx: 'PA9' }, { id: 6, rx: 'PC7', tx: 'PC6' }]);
  assert.equal(pins.gpsUart, 6, 'serial 5 with the GPS function = UART6');
  assert.deepEqual(pins.pads, [{ name: 'M1', pin: 'PB6' }, { name: 'M2', pin: 'PB7' }, { name: 'LED', pin: 'PA8' }]);
  assert.deepEqual(missing, ['Analog OSD']);
  assert.deepEqual(lintPins(pins), []);
});

test('Betaflight 4.5 config.h -> board pins', () => {
  const { pins, mcu } = parseBetaflight(CONFIG_H);
  assert.equal(mcu, 'STM32F722');
  assert.equal(pins.id, 'TESTF722');
  assert.deepEqual([pins.imuCs, pins.imuSck, pins.imuAlign], ['PA4', 'PA5', 7]);
  assert.deepEqual([pins.osdCs, pins.osdSck, pins.osdMosi], ['PB12', 'PB13', 'PB15']);
  assert.deepEqual([pins.baroType, pins.vbat, pins.vbatScale], ['DPS310', 'PC1', 109]);
  assert.equal(pins.uarts.length, 2);
  const issues = lintPins(pins);
  assert.ok(issues.some((i) => /log flash/i.test(i)));
});

test('lint catches a pin used twice', () => {
  const { pins } = parseBetaflight(DIFF);
  pins.beeper = 'PA4';
  assert.ok(lintPins(pins).some((i) => /PA4 is used by imuCs and beeper/.test(i)));
});

test('target files validate (targets/*.json and the example)', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { validateTarget } = await import('../src/shared/targets.js');
  const dir = new URL('../../targets/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const t = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    assert.deepEqual(validateTarget(t, f.startsWith('_') ? undefined : f), [], f);
  }
  assert.ok(validateTarget({ id: 'x' }).length > 3, 'nonsense is refused');
});

test('baro names from Betaflight', async () => {
  const { baroFromBetaflight } = await import('../src/shared/bfimport.js');
  assert.deepEqual(['BMP280', 'BME280', 'DPS310', 'SPL06', 'BMP388', 'BMP390', 'BMP581', 'MS5611', 'LPS22HB', 'LPS22DF', 'QMP6988'].map(baroFromBetaflight),
    ['BMP280', 'BMP280', 'DPS310', 'DPS310', 'BMP388', 'BMP388', 'BMP581', 'MS5611', 'LPS22', 'auto', 'auto']);
  const one = parseBetaflight('#define USE_BARO_BMP388\n#define I2C1_SDA_PIN PB9\n#define I2C1_SCL_PIN PB8');
  assert.equal(one.pins.baroType, 'BMP388');
  const several = parseBetaflight('#define USE_BARO_BMP280\n#define USE_BARO_DPS310');
  assert.equal(several.pins.baroType, 'auto', 'boards listing several baros detect at boot');
});
