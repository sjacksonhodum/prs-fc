# Custom boards and board targets

PRS-FC builds one **generic firmware per MCU**. It holds no pin map; it reads one from a
**board config** saved on the flight controller, the same idea as Betaflight's unified
targets. You can run PRS-FC on most F4, F7 and H7 flight controllers without compiling
anything:

| Firmware | MCU | Notes |
|---|---|---|
| `GENERIC_F405` | STM32F405 | 1 kHz IMU, 400 ms log pre-trigger |
| `GENERIC_F411` | STM32F411 | 500 Hz IMU and flight logging (less RAM and CPU) |
| `GENERIC_F722` | STM32F722 / F7X2 | 1 kHz |
| `GENERIC_F745` | STM32F745 | 1 kHz |
| `GENERIC_H743` | STM32H743 | 1 kHz |

Once a board works, submit its config as a **board target**. After it's merged, everyone
finds the board by name in the flasher, and its pins are applied automatically after
flashing.

> **Status:** the generic F4/F7 firmwares compile and pass the PC tests, but haven't been
> flown yet. Bench-test before flying, and report what you find.

## What a board needs

- An **SPI IMU**, detected at boot:
  - MPU6000, MPU6500, MPU9250 / 9255
  - ICM-20600 / 20601 / 20602 / 20608 / 20689 / 20690
  - ICM-42688-P, ICM-42605, ICM-42622, ICM-42686-P, IIM-42652
  - BMI270, BMI160
  - LSM6DSL, LSM6DSO / DSOX, LSM6DSR, ISM330DHCX

  The CLI command `probe` shows the chip's ID if it isn't detected.
- An **I2C barometer**, detected at boot (or pick it on Board pins):
  - DPS310, SPL06
  - BMP280 / BME280, BMP388 / BMP390, BMP581 / BMP585
  - MS5611 / MS5607
  - LPS22HB / LPS22HH

  Not yet: LPS22DF, QMP6988, and baros on SPI.
- **Onboard SPI flash** for logs (W25Q, at least 8 MB recommended). Without it the board
  flies, but nothing is logged.
- An **8 MHz crystal** (almost every flight controller has one; others run from the internal
  oscillator)
- Two free UARTs: one for the GPS and one for the radio link (LoRa or MAVLink)

## 1. Save the Betaflight config first

Before flashing PRS-FC, connect the board to the Betaflight Configurator, open the **CLI**,
type `diff all` and copy everything it prints into a text file. That lists the board's pins
(`resource` lines) and its IMU alignment.

Already flashed something else? Find the board's `config.h` in the
[Betaflight config repository](https://github.com/betaflight/config/tree/master/configs)
(the folder named after the board, e.g. `SPEEDYBEEF405V4`).

## 2. Flash the generic firmware

In the configurator: **Firmware flasher → Change → Base firmware → Base STM32F405** (pick your MCU),
then flash as usual. The configurator shows the board's MCU on the Betaflight CLI line:
`# Betaflight / STM32F405 (S405)`.

Settings already on the board are kept; the board config lives in the settings flash.

## 3. Set the pins

Connect. The bell shows **Set up this board's pins**. Open **Ports & modules → Board pins**:

1. Paste the `diff all` output (or `config.h`) into **Start from Betaflight** and press
   **Import**. It fills in the IMU, barometer, flash, analog OSD chip, beeper, LED, battery
   ADC, UARTs, GPS UART and motor pads, and lists anything it didn't find.
2. Fill in the **Target id** (Betaflight's `board_name`, e.g. `SPEEDYBEEF405V4`) and a name.
3. Read the **Check** panel: it flags pins used twice, a missing IMU or baro, and a GPS UART
   without pins.
4. **Save to FC**, then reboot when asked.

You can also type pins in by hand (`PA4`, `PC13`…). Pins on SPI and I2C must be ones the
chip can route to that peripheral; the firmware works out which SPI, I2C or UART instance
from the pins.

## 4. Check it works

- **Sensors**: IMU and barometer readings move when you tilt and blow on the board
- **CLI** → `status`: IMU, baro and flash detected, the board name shown
- **Ports**: the UARTs you set are listed. Put the radio link on one and check the link
- **Logs**: run `sim` in the CLI and check a log appears and downloads
- **Pin I/O**: the motor pads you listed can drive an LED

If the IMU isn't found, check the CS pin and the SPI pins first; if roll and pitch read the
wrong way, change **Alignment** (it doesn't affect launch or apogee detection).

## 5. Submit it as a target

On **Board pins**, press **Submit as target**. A GitHub issue opens with the target file
filled in; tick what you tested and submit. Or **Download target file** and open a pull
request adding it to [`targets/`](../targets) yourself.

Target files look like [`targets/_example.json`](../targets/_example.json). Every pull request
checks them: the file name, the MCU and firmware matching, pin syntax, pins used twice, and
that the IMU, baro and UARTs are complete. Merged targets start as `community`; a maintainer
marks them `verified` after checking one.

## How it works

- `firmware/src/boardcfg.*`: the pin map. Built-in boards (Foxeer H743) fill it from their
  header; generic builds load it from the settings flash (record `BRD1`) and accept a new one
  from the configurator (`CONFIG_SET` with `board.pins`), applied on the next boot.
- The drivers (IMU, baro, flash, analog OSD, beeper, power ADC, GPS, radio link, ports)
  create their SPI, I2C and UART objects from it at boot.
- `targets/*.json` is checked and bundled into the configurator as `targets.json`
  (`web/scripts/targets.mjs`). Flashing a target flashes its generic firmware and then
  writes its pins when the board connects.

Not supported on generic boards yet: the PRS power board (Foxeer only), baros on SPI, a
second IMU, and current sensors other than a plain ADC pin.
