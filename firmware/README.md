# PRS-FC firmware: Foxeer H743

PlatformIO, STM32 Arduino core. One target: the **Foxeer H743 (4-8S)** flight controller, running the ProjectRocketship-3 flight computer firmware (bench-verified on the real board 2026-11-15, ELRS link verified 2026-11-19), plus the PRS-FC I/O core and a bridge to the web configurator.

```sh
pio run                      # build (.pio/build/foxeer_h743/firmware.bin)
pio run -t upload            # flash over USB DFU (hold BOOT the first time; later, type "dfu" in the console)
pio device monitor           # console at 115200, type "help"
make -C test/host            # PC tests: flight core (320) + configurator bridge (needs Node 18+)
python3 tools/fc.py flash    # build + flash without pressing BOOT
```

Or flash from the browser: `cd ../web && npm run firmware:release`, then the **Firmware flasher** tab offers the build as a release.

**Read [`../docs/SETUP.md`](../docs/SETUP.md) before flying:** wiring, ELRS / EdgeTX settings, DJI setup, pre-flight checklist.

## Layout

| Path | What |
|---|---|
| `include/config.h` | **All user settings**: receiver link mode and UART, OSD grid, GPS, battery, logging, launch detection |
| `include/board.h` | Foxeer H743 pin map (sensors, UARTs, ADC, beeper, LED) |
| `include/prs_pins.h` | Motor / LED pads for the I/O core, plus the pins it may never touch |
| `lib/RocketCore/` | Hardware-independent core: flight logic, Kalman, AHRS, CRSF, rocket protocol, MSP, OSD layout, log format (unit-tested on the PC) |
| `src/main.cpp` | Main loop: sensors → flight computer → link, OSD, logger, I/O, console |
| `src/imu.* baro.* gps.* power.* beeper.*` | Drivers: MPU6000 / MPU6500 / ICM42688P (SPI2), DPS310 (I2C1), u-blox / NMEA GPS (UART6), ADC, buzzer |
| `src/flashlog.* logger.*` | W25Q128 16 MB append-only log: every IMU sample in flight (1 kHz, ~4.3 min of flight per 16 MB), 10 Hz on the pad, 2 s of full-rate pre-launch history, plus a system record (power outputs, recording, air unit, CPU, MCU + IMU temperature, IMU rate, SNR) at 10 Hz in flight / 2 Hz on the pad and on every change. Download + erase between flights |
| `src/link.*` | **Radio link** (LoRa radio by default, or an ELRS receiver): telemetry down, commands up. See "Radio link" below |
| `src/osd.*` | MSP DisplayPort OSD for DJI O3 / O4, Vista, Walksnail, HDZero |
| `src/system.*` | Watchdog, reset cause, warm restart from RTC backup registers, DFU jump |
| `src/console.*` | USB text console (`help`) |
| `src/msp_host.*` | **Configurator bridge**: MSP v2 (`docs/PROTOCOL.md`) on the same USB port |
| `src/io_core.*`, `src/io/`, `src/logic/` | I/O core: motor pads as GPIO, inputs, DVR trigger, NeoPixels, Programmer |
| `src/config_defaults.cpp` | I/O defaults and default programs (mirror `web/src/shared/defaults.js`) |
| `src/radio/lora_cmd.*` | LoRa uplink decoder (not wired: this board has no LoRa radio) |
| `test/host/` | PC test suites; `msp_host_test.cpp` + `check_msp.mjs` test the bridge |
| `tools/` | `fc.py` (flash / commands), `elrs_wifi.sh` (ELRS web UI over a WiFi dongle), `ground/` (log download, link test, Python protocol mirror) |
| `boards/foxeer_h743.json` | PlatformIO board definition (STM32H743VIT6, HSI clock) |
| `backups/` | Your original Betaflight 4.5.3 flash image (local only, not in git) |

## Pins

| Function | Pads | MCU |
|---|---|---|
| IMU (SPI2) | on board | PB13/14/15, CS PB12 |
| Baro DPS310 (I2C1) | on board | PB8 / PB9 |
| Log flash W25Q128 (SPI3) | on board | PC10/11/12, CS PA15 |
| **LoRa rocket radio** (Heltec V3, default) or ELRS receiver | DJI plug **T7/R7**: Heltec pin 7 → R7, pin 6 → T7, 5V, GND | UART7 PE8 / PE7 |
| DJI / Walksnail / HDZero MSP (default) | **T2/R2** | USART2 PA2 / PA3 |
| GPS | **T6/R6** | USART6 PC6 / PC7 |
| Battery / current | main pads | PC3 / PC2 (ADC3) |
| Buzzer / status LED | BZ / on board | PD2 / PC13 |
| Motor pads M1–M8 | M1–M8 | PB4, PB5, PB0, PB1, PD12, PD13, PC8, PC9 (TIM3/TIM4/TIM8) |
| LED strip | LED | PA8 (TIM1 CH1) |

The receiver can move to T1/R1, T2/R2 or T3/R3 and the air unit to T1/R1 or the DJI plug: `RX_UART` / `OSD_UART` in `config.h`. The motor-pad map was read out of this board's own Betaflight config.

## OSD: digital and analog

- **Digital (DJI O3/O4, WTFOS, Walksnail, HDZero):** MSP DisplayPort on `OSD_UART`. This always runs.
- **Analog:** the onboard AT7456E on SPI1 (SCK PA5, MISO PA6, MOSI PA7, CS PA4, read from this board's Betaflight config). Camera video goes into the **CAM** pad and comes out of the **VTX** pad with the overlay.
- **Settings:** the configurator's OSD tab sets **Analog / Digital HD**, the analog system (Auto / PAL / NTSC) and units, then *Save to FC*. In digital mode the analog overlay is off and video passes through clean. The screen is the same fixed rocket layout in both modes: 30 columns on analog, 53 on DJI.
- **Profiles:** the OSD tab's Pad / Flight / Recovery layouts and the phase switching are saved to the FC (*Save to FC*, or *Save layouts to FC* the first time). Each profile has an analog and a digital layout, and the FC draws whichever the flight phase selects (`src/osd_screens.cpp`). *Show on FC* previews a profile until the next arm. Until layouts are saved, the built-in rocket screen is shown.
- **Fonts:** characters are ASCII, matching the Betaflight font these boards ship with. If analog text looks wrong, upload a font from the OSD tab (MSP `OSD_FONT_WRITE`).
- **Check from the CLI:** `osd` shows whether the chip is found, which standard it detected, and whether the camera signal is present.

## Power distribution board (ESC connector)

`PDB_ENABLED` in `config.h` (default on) drives the rocket power board (rev A) through the 8-pin ESC connector (`src/pdb.cpp`):

| ESC pin | FC pad | MCU | Board channel | Default |
|---|---|---|---|---|
| 6 | M4 | PB1 | CH1 (J10) | **Video TX**, on at power-up |
| 7 | Curr | PC2 | CH2 (J20) | Output 2, off |
| 8 | R8 | PE0 | CH3 (J30) | **DVR**, on while recording |
| 3 | M1 | PB4 | CH4 (J40) | Output 4, off |
| 4 | M2 | PB5 | CH5 (J50) | Output 5, off |
| 5 | M3 | PB0 | CH6 PYRO | held LOW, never driven |

- **First thing at boot:** all six pins are driven low.
- **Pins are reserved for the board:** the I/O core can't use them, and there's no PWM or servo output anywhere.
- **Current sensing is off,** because the Curr pin is CH2.
- **Saved on the FC:** names, short labels, power-up state and "on while recording" are edited in the configurator's Power tab and kept in the last sector of the MCU's flash (`src/settings_store.cpp`). They survive firmware updates; a full chip erase clears them.
- **Switching:** Power tab, the Ground station power widget, or the radio command `CMD_OUTPUT` (11).

**Recording.** Starting or stopping recording (on arm, or with the Record command) switches the "on while recording" channels, and the DJI air unit records while the FC reports ARMED to it. Each step is reported as an event, which goes over LoRa and appears on the ground radio's Events page:
- `REC ON DVR + AIR UNIT`
- `REC ON DVR, NO AIR UNIT`
- `REC FAIL: NO DVR, AIR UNIT OFF`
- `REC WARN: AIR UNIT LOST` and `REC: AIR UNIT ONLINE` while recording
- `REC OFF`

If nothing could record, the Record command is refused with `NO DVR/AIR UNIT`. The status frame carries a recording bit and each channel's state.

## Radio link

`LINK_MODE` in `config.h` picks what is on the link UART:

- **`LINK_MODE_LORA` (default):** a Heltec V3 running [`../lora/`](../lora/) at 230400 baud. The radio reports its byte budget four times a second (a `RadioStatus` frame, sub-type `L`), and the FC sends exactly that much: fast and status frames 3:1 in flight, 1:1 on the ground, and events. Commands come back as the same `MSP_WRITE` frames as below. The console `status` command shows `LoRa radio OK` and the budget.
- **`LINK_MODE_CRSF` (ExpressLRS, benched)** and **`LINK_MODE_AIRPORT`:** carried over unchanged from ProjectRocketship-3, as described below.

ExpressLRS details:

- **Receiver protocol:** CRSF at 420000 baud (ELRS receiver "Serial Protocol" = CRSF), or ELRS Airport.
- **Downlink:** a byte budget (`TELEMETRY_BYTES_PER_SEC`, 140 B/s for 250 Hz at Telem Ratio 1:2) spread over a schedule of frames:
  - standard CRSF GPS, battery, baro altitude and flight mode, so the handset shows coordinates, altitude and state on its own telemetry screen
  - custom `0x80` frames: `F` fast (altitude, speed, IMU, attitude, battery), `S` status (GPS, maxima, link, health), `E` events (sent 3×)
- **Uplink:** commands inside a CRSF `MSP_WRITE` frame (MSP command 250): ping, zero altitude, log on/off, find-me buzzer, arm, record start/stop, plus erase / reboot / sim behind a key. Duplicates (same sequence number) are ACKed but not run twice.
- **Ground side:** the EdgeTX bridge script in [`../radio/`](../radio/) passes both directions over the radio's USB port. The web configurator's Ground station reads it (Links › ELRS), and so do `tools/ground/*.py`.
- **Formats:** `lib/RocketCore/src/rocket_proto.h`. Mirrors: `web/src/shared/prs3.js` and `tools/ground/rocket_protocol.py`. Keep all three in sync; `web/test/prs3.test.js` uses byte vectors from the C++ encoder.

## Web configurator over USB

The USB port carries the text console and MSP v2 at once: a frame starts with `$X`, anything else is a console line. While the configurator is connected, events go out as MSP `EVENT` frames instead of text.

| Works | Notes |
|---|---|
| Live telemetry, sensors, attitude, GPS, link, battery | The 220-byte frame from `docs/PROTOCOL.md`. Flight states map BOOT/CALIB → Safe, DESCENT → Drogue descent |
| Arm / disarm, zero altitude, log on/off, locator beeper, recalibrate | Same rules as the console (`runCommand`) |
| Recording, GPIO, DVR, LED commands | I/O core |
| CLI tab | Every console command except `dump` |
| Logs tab | Reads the raw flash; the web UI converts the 64-byte records to its log format |
| Reboot / reboot to DFU | The flasher uses this |

**Settings are read-only from the web UI.** The configurator shows the values this firmware really runs (board, UARTs, receiver, launch detection, battery, GPS, logging); everything else comes from its Foxeer defaults. Saving answers with "edit config.h and reflash". Pyro, switched power rails, servos, VTX control and the analog OSD font have no hardware path in this firmware yet.

## I/O core

Motor pads as GPIO, edge-captured inputs, the DVR trigger, NeoPixels and the Programmer. Moved over from the earlier I/O-only firmware and now fed by the flight core: launch, burnout, apogee, landing, GPS, link and arm events reach the default programs, and program actions drive the buzzer, logging and DVR. Defaults (`src/config_defaults.cpp`):
- input 1 on M3
- DVR on M4 (off)
- outputs off
- LED strip off: the bit-banged NeoPixel driver masks interrupts long enough to drop ELRS bytes at 420 kbaud

`rec` in the console toggles recording.

## Backup / going back to Betaflight

Your original Betaflight 4.5.3 image (with your settings) was read off the board on 2026-11-15 and is in `backups/foxeer_h743_original_flash.bin` (local only). To restore it, put the FC in DFU mode and run:

```sh
~/.platformio/packages/tool-dfuutil/bin/dfu-util -a 0 -s 0x08000000:leave -D backups/foxeer_h743_original_flash.bin
```

The STM32 ROM bootloader can't be overwritten, so the Betaflight Configurator can always reflash the board too.
