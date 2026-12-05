# Porting to another flight controller

PRS-FC runs on the Foxeer H743, and on most F405, F411, F722, F745 and H743 boards through
the generic firmwares.

**Start with a custom board, not a port.** If your board has an SPI IMU, an I2C barometer
and SPI flash, flash the generic firmware for its MCU, import the pins from Betaflight and
submit it as a target: no code, no compiler. See [CUSTOM_TARGETS.md](CUSTOM_TARGETS.md).

This guide is for what a target file can't do: a new MCU family, a new sensor driver, SPI
baros, SD-card logging, or a board with its own hardware (like the PRS power board).

If you'd rather ask for a board than port it, use **Request a board** in the configurator
(Settings, the welcome page or the flasher), or open a
[board request issue](https://github.com/sjacksonhodum/prs-fc/issues/new?template=board-request.yml).

## Is the board a good fit?

| | Easy | Some work | Hard |
|---|---|---|---|
| MCU | STM32F405 / F411 / F722 / F745 / H743 (base firmware) | STM32H723 / H725 / H750 | AT32, RP2350, ESP32 |
| IMU | MPU6000/6500/9250, ICM-206xx, ICM-426xx, BMI270, BMI160, LSM6DSL/DSO/DSR on SPI | ICM-42670, LSM6DSV, BMI088 (new driver) | IMU on I2C |
| Baro | DPS310, SPL06, BMP280, BMP388/390, BMP581/585, MS5611/5607, LPS22HB/HH on I2C | LPS22DF, QMP6988 (new driver), any baro on SPI | None (no altitude) |
| Log storage | SPI NOR flash (W25Qxx) | | SD card only (new backend) |
| OSD | AT7456E analog, or none (DJI MSP needs no chip) | | |

The clock setup, flash layout, settings sector and DFU address for the F405, F411, F722,
F745 and H743 are done (`include/boards/generic.h`, `src/clock_f4f7.c`, `src/system.cpp`,
`src/settings_store.cpp`), and the pin map is a board config, so on those MCUs "Some work"
above means a driver, not a port. F4 boards have less RAM: the generic F4 envs lower
`LOG_PRETRIGGER_MS` and `FLASHLOG_QUEUE` in `platformio.ini` (the pre-launch buffer takes
64 bytes per millisecond).

## What is board-specific

**Firmware**

| File | What to set |
|---|---|
| `firmware/boards/<board>.json` | PlatformIO board definition (MCU, flash and RAM size, Arduino variant) |
| `firmware/platformio.ini` | A new `[env:<board>]` with `-DBOARD_<NAME>`. The env name, upper-cased, is the board id everywhere: env `matek_h743` → `MATEK_H743` |
| `firmware/include/boards/<board>.h` | Pin map: IMU, baro, flash and OSD buses, ADC, beeper, LED. `BOARD_UARTS`: the UARTs users may give to the radio, air unit or SmartAudio, with their pads. Board id, label, MCU, bootloader address, settings sector |
| `firmware/include/boards/<board>_pads.h` | Motor/LED pads the I/O core may use, and every pin it must never touch |
| `firmware/include/prs_board.h`, `prs_pins.h` | Add the `#elif defined(BOARD_<NAME>)` lines |

MCU-specific parts to check on a non-H7 board:

- `src/system.cpp`: DFU jump (cache calls exist only on F7/H7), backup registers, USB clock
- `src/settings_store.cpp`: flash sector size and programming word size
- `src/power.cpp`: ADC resolution and the temperature sensor channel
- `include/boards/<board>.h`: `BOOTLOADER_ADDR` and `SETTINGS_ADDR` (see ST AN2606 and the
  reference manual's flash map)

**Configurator**

| File | What to set |
|---|---|
| `web/src/shared/constants.js` | A `BOARD_TARGETS` entry with the same id as `BOARD_ID`: label, MCU, UARTs (matching `BOARD_UARTS`), pads, fixed pins |

## Finding the pins

1. **Betaflight target:** find the board's unified target in
   [betaflight/config](https://github.com/betaflight/config) (`configs/<TARGET>/config.h`).
   It lists every bus, UART, motor pad and ADC pin.
2. **ArduPilot hwdef**, if one exists (`libraries/AP_HAL_ChibiOS/hwdef/<board>/hwdef.dat`).
   It's a good cross-check, especially for IMU orientation.
3. **The board itself:** in the Betaflight CLI, `resource` and `timer` print the pins it
   really uses. Save `diff all` before flashing PRS-FC so you can go back.

Note the IMU rotation (`IMU_ALIGN` or `align_board`) too: `src/imu.cpp` maps the chip axes
to the board.

## Bring-up checklist

Work through these in order and don't skip ahead:

1. `pio run -e <board>` builds.
2. Flash over DFU. The USB console answers `version` and `status`.
3. `status` shows the IMU, baro and flash found. Fix bus pins until it does.
4. The configurator connects. Sensors move the right way on the IMU tab.
5. `cd web && npm run conformance -- --port /dev/tty.usbmodem…` passes.
6. Radio link: the rocket Heltec shows `FC OK`, and the ground station gets telemetry.
7. GPS fix, OSD visible, beeper works, power outputs switch (if wired).
8. `sim` in the CLI flies a simulated flight. The log downloads and plots correctly.
9. A real low-risk flight with a backup recovery system.

## Submitting a port

Once a port is merged, the build workflow compiles it and the web flasher lists it on the
next deploy: users find it with the board search and flash it like the Foxeer. Every pull
request is built and tested automatically, so you'll see straight away if it compiles.

Open a pull request with:

- the board files and configurator entry
- where the pin map came from (Betaflight target, hwdef, your own measurements)
- the conformance output and a log from step 8
- photos of the wiring you tested with

Keep each port to its own files where possible, so boards don't break each other.
