# Foxeer H743 firmware ↔ configurator

`firmware/` is the ProjectRocketship-3 flight computer for the Foxeer H743, with the PRS-FC I/O core and an MSP v2 bridge (`firmware/src/msp_host.cpp`) added. The configurator only knows `PROTOCOL.md`. This page lists what the bridge maps and what is still missing. The simulator (`web/src/sim/fc-sim.js`) remains the reference for behaviour the firmware doesn't have yet.

## 1. Board

`BOARD_TARGETS` in `web/src/shared/constants.js` has one entry, `FOXEER_H743`:
- sensors and UARTs from `firmware/include/board.h`
- motor/timer pads read out of the board's own Betaflight 4.5.3 config: M1 PB4, M2 PB5, M3 PB0, M4 PB1, M5 PD12, M6 PD13, M7 PC8, M8 PC9, LED PA8

`firmware/include/prs_pins.h` mirrors the pads and lists the pins the I/O core may never touch.

Configs saved for boards that no longer exist (F722, custom) load with the Foxeer board and UART layout (`mergeConfig` in `web/src/shared/defaults.js`).

## 2. What the bridge does

| Configurator | Firmware source | Notes |
|---|---|---|
| FC_INFO | `CRAFT_NAME`, `FW_VERSION`, UID | `board: FOXEER_H743`, `configWritable: false` |
| TELEMETRY (220 B) | `Rocket R`, `FlightComputer` | Attitude from the AHRS, acc in calibrated g, GPS, battery, ELRS link stats and RC channels, log usage, maxima, loop rate, I/O bits. Rails, pyro and servos are zero |
| Phase | `FlightState` | BOOT/CALIB → SAFE, PAD, BOOST, COAST, DESCENT → DROGUE, LANDED |
| STATUS | arming blockers from sensor health and state; pad position as `home` | |
| CONFIG_GET | `config.h` values: board, ports, receiver, flight, power, gps, blackbox, telemetry, osd, leds | The web UI fills every other field from its Foxeer defaults |
| CONFIG_SET / SAVE / DEFAULTS | `power` and `osd` (`writableSections` / `writableKeys` in FC_INFO) | Power board channel names, labels, power-up state and "on while recording"; OSD mode (analog / digital), analog system (auto / PAL / NTSC) and units. Saved in the MCU's flash. Everything else: "edit firmware/include/config.h and reflash" |
| COMMAND | `runCommand()` (same as the console and the radio) | arm, disarm, zero_baro, log, buzzer/findme, calibrate_acc, sim_flight, ping; record, gpio, dvr, led → I/O core. Anything else: `{ok:false}` with a reason |
| EVENT | `postEvent()` | Pushed while the configurator is connected (text console output pauses) |
| LOG_LIST / READ / ERASE | `flashlog` | One log, `FLASH`, in the raw 64-byte record format. `web/src/shared/prs3.js` converts it to PRSLOG1 for plotting. Erase = whole flash, pad/landed only |
| CLI | `console::execLine` | Every console command except `dump` |
| REBOOT | `sys::reboot` / `sys::rebootToDfu` | Refused in flight |
| DOWNLINK | link counters, per-frame stats | `mode` (lora / crsf / airport), `radioAgeMs` (last report from the rocket Heltec), each frame type's rate, count and last bytes |
| RADIO_PT | `link::passthrough` | Bytes to and from the rocket LoRa radio on the link UART: the flasher updates its firmware and settings through the FC. Telemetry pauses until 4 s after the last call; refused in flight |
| OSD_FONT_WRITE | `osd_analog::writeChar` | Font upload into the AT7456E's NVM, refused while armed |
| TELEMETRY `cpu` | `R.loopAvgUs` | Main loop time as a share of a 1 ms budget |
| GPS_SV, SIM | empty / refused | No satellite list from the GPS driver; the simulator protocol is sim-only |

Tests: `make -C firmware/test/host msp` compiles the real `msp_host.cpp` on the PC with stubbed drivers and checks every reply with the configurator's parsers. On hardware: `cd web && npm run conformance -- --port /dev/tty.usbmodem*`.

## 3. Radio link

`LINK_MODE` in `firmware/include/config.h` selects what is on the link UART (`RX_UART`). Every mode carries the same frames (`lib/RocketCore/src/rocket_proto.h`).

**LoRa (default, `LINK_MODE_LORA`).** A Heltec V3 running `lora/` (rocket env) sits on the UART at 230400 baud.
- It sends the FC a `RadioStatus` frame (custom `0x80`, sub-type `L`) four times a second. The frame carries the byte budget its radio settings allow, the ground RSSI and SNR, and the uplink LQ.
- `link.cpp` paces telemetry to that budget and uses a LoRa schedule: fast and status frames only (3:1 in flight, 1:1 on the ground), no standard CRSF sensor frames.
- "Link up" (`F_LINK`) means the ground radio is heard.
- Commands arrive as the same `MSP_WRITE` frames as over ELRS. `CMD_RECORD` (10) was added for start and stop recording.
- See `lora/README.md`.

**ELRS (`LINK_MODE_CRSF`, benched).** The web side speaks it:
- `web/src/shared/prs3.js` decodes the custom `0x80` frames (fast, status, event) and builds the `MSP_WRITE` command frame
- `web/src/shared/groundlink.js` feeds these frames into the Ground station
- `web/src/core/gshub.js` sends commands over ELRS when that's the only uplink, and matches the firmware's CMD ACK / REFUSED events to the command log

The radio side is `radio/` (the EdgeTX bridge). `web/test/prs3.test.js` uses byte vectors from the C++ encoder.

## 4. Not in the firmware yet

| Feature | Simulator reference | Notes |
|---|---|---|
| Writable config | `CONFIG_GET/SET/SAVE` | JSON → `config.h` equivalents in flash. Then most tabs become editable |
| Pyro | `#schedulePyro`, `#pyroTick`, `#firePyro` | Needs hardware: separate arming switch in series, continuity sense on each channel |
| System idle, PWM rails | `setSystemIdle` | The power board's five on/off channels are implemented (`src/pdb.cpp`); idle modes are not |
| Servos | `#servoTick` | Removed on purpose: M1/M2 drive the power board, whose CH4/CH5 jumpers stay in power mode |
| VTX control | `vtx` actions | `rocket-vtx-controller` has SmartAudio v2 framing to drop in |
| OSD profiles / layouts from the UI | `osd` section | The screen is fixed in `lib/RocketCore/src/osd_layout.cpp` (53 columns on DJI, 30 on analog). Mode, analog system and units are settable |
| Recording timeout, RunCam protocol | `#recordingTick` | Recording is the I/O core's flag + DVR trigger |
| GPS satellite list | `GPS_SV` | Parse UBX NAV-SAT |
| NeoPixels with ELRS | `leds.js` | Needs a DMA/timer driver instead of bit-banging (or a UART FIFO) before it can be enabled |

## 5. Worth deciding early

- **High-g accelerometer.** The on-board IMU is ±16 g. When it clips, the firmware flags `ACCEL CLIPPED` and leans on the baro. H-class motors and up need an ADXL375 or H3LIS331 on a second bus.
- **Pyro hardware**, as above, before any pyro code.
