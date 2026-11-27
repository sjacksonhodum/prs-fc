# Bringing the real firmware in

The configurator only knows the protocol in `PROTOCOL.md`. The simulator (`web/src/sim/fc-sim.js`) is a working reference for every behaviour the firmware needs. Read it side by side with the existing ELRS / Foxeer FC code.

## 1. Board targets

Replace the placeholder entries in `web/src/shared/constants.js` → `BOARD_TARGETS` with values from the real target files:

- MCU, UART list and default UART functions
- IMU / baro / OSD chip and bus, flash chip and size
- `pins`: the GPIOs that can drive power rails (pads you actually wired)

Fixed boards lock the sensor fields in the UI; custom boards leave them editable.

## 2. Firmware checklist, mapped to sim code

| Feature | Sim reference | Notes |
|---|---|---|
| MSP v2 parser and reply | `#handle` | reuse the existing MSP code if the old project has one |
| Config as JSON sections | `CONFIG_GET/SET/SAVE` | ArduinoJson or a small schema'd serializer. Persist to flash |
| Telemetry stream | `#telemetry`, `tick` | pack per `TELEMETRY_FIELDS` order exactly |
| Altitude estimate | `#sensors` (complementary filter) | baro + vertical accel, Kp 3, Ki 4 |
| Phase detection | `#phaseTick` | launch accel + hold, burnout, apogee after lockout, landed |
| Pyro | `#schedulePyro`, `#pyroTick`, `#firePyro` | lockouts: armed, min altitude, tilt. Continuity read on ADC |
| Power rails | `setRail`, `setSystemIdle` | on / idle / off. Idle = off, PWM duty, or standby pin |
| Recording and timeout | `startRecording`, `#recordingTick` | rail, GPIO pulse or RunCam protocol |
| Triggers | `emit`, `#evaluateTriggers`, `#levelTriggers`, `#runAction` | edge-detected level events, `once` resets on arm |
| Blackbox | `startLog`, `#logTick`, `stopLog` | pre-trigger ring, per-phase rate, format in `logformat.js` |
| Pre-arm checks | `armingBlockers` | strings are shown verbatim in the UI |
| CLI | `cli` | `diff` output must round-trip through `set` |
| Reboot to DFU | `REBOOT` mode 1 | jump to the system bootloader (0x1FF00000 on F7, 0x1FF09800 on H7) |

## 3. Things worth deciding early

- **High-g accelerometer.** The boost on a G80 already reaches 10 g. H-class and up can saturate a ±16 g IMU, and launch/burnout detection then degrades. The UI supports an ADXL375 or H3LIS331 on a second bus.
- **Pyro hardware.** It needs a separate arming switch in series with the FC arming, plus continuity sense on each channel.
- **SmartAudio.** `rocket-vtx-controller` (in `~/Documents/PlatformIO/Projects`) already has working SmartAudio v2 framing that can be dropped in for the `vtx` actions.

## 4. Testing against the UI

Run `npm run dev`, connect the board, and work through the tabs. A missing or wrongly sized telemetry field shows up immediately as garbage values. Compare against the simulator, which is known-good.
