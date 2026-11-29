# From simulator to flight: implementation and test plan

The configurator and simulator are done. Everything below is about making real firmware behave like the simulator, then proving it on the bench, on the ground, and in the air. Each stage has an exit test, and you don't move on until it passes.

## Stage 0 — Bring the old project in ✅ (2026-11-28)

- The ProjectRocketship-3 Foxeer H743 firmware is now `firmware/` and builds as-is (flight core, sensors, ELRS link, DJI OSD, flash log).
- `BOARD_TARGETS` holds only the Foxeer H743, with the motor/timer pads read out of the board's own Betaflight config.
- **Exit:** met. Builds, 320 host tests pass, the UI shows the board's real pins.

## Stage 1 — Protocol first (bridge done, needs the board)

`firmware/src/msp_host.cpp` implements the MSP v2 commands in `docs/PROTOCOL.md` on top of the flight core: FC_INFO, TELEMETRY, STATUS, CONFIG_GET (read-only), COMMAND, CLI, LOG_LIST/READ/ERASE, REBOOT. `make -C firmware/test/host msp` checks it on the PC with the configurator's own parsers. Still to do on hardware:

```sh
cd web && npm i -D serialport
npm run conformance -- --port /dev/tty.usbmodem*
```

The conformance runner checks frame sizes, stream rate, config round-trips, CLI, logs and error replies. It never arms or saves. Run it after every firmware change.

- **Exit:** conformance passes with the real board, and every configurator tab loads without errors.

## Stage 2 — Sensors and estimation (1 week)

| Test | How | Pass |
|---|---|---|
| IMU orientation | Rotate the board by hand, watch the IMU tab 3D model | Model follows; nose = +Z |
| Accelerometer at rest | Conformance "physically sane" check | 1.00 ± 0.02 g after calibration |
| Baro noise | Barometer tab, "Noise (1 s)" | < 0.3 m RMS with the bay closed |
| Baro response | Lift the board 2 m (stairs) | Altitude follows within 0.5 m |
| Vacuum test | Sealed jar + hand pump: pull down ~200 m of pressure altitude, release slowly | Altitude rises and falls smoothly, no spikes |
| GPS | Outdoors, GPS tab | 3D fix < 60 s cold, track matches walking route |

- **Exit:** a blackbox log of the vacuum test shows a clean simulated "apogee".

## Stage 3 — Flight logic in the loop (1 week)

This is the highest-value stage. Add a firmware **sensor-injection mode**: the FC accepts IMU, baro and GPS samples over MSP instead of reading its chips. Then replay the simulator's flights (and later your real logs) through the real phase detection, pyro scheduler, triggers and logger.

- Feed the simulator flight into the firmware and compare event times (launch, burnout, apogee, deploys, landed) with the simulator's. Target: within 50 ms.
- Replay edge cases:
  - transonic baro spike
  - a motor that never ignites
  - early deploy
  - baro failure mid-flight
  - low battery
  - RX loss
  - a recording timeout during descent
- **Exit:** every replayed flight produces the same events and pyro times as the simulator.

## Stage 4 — Outputs on the bench (3–4 days)

| Test | How | Pass |
|---|---|---|
| Pyro continuity | 1 Ω resistor / e-match simulator on each channel | Pre-flight shows continuity; removing it flags "Open circuit" |
| Pyro firing | **Flashlight bulbs or LEDs, never live charges.** Recovery tab, test fire | Bulb lights for the configured duration |
| Pyro in sequence | Sensor injection + bulbs | Bulbs light at apogee / 150 m in the replayed flight |
| Power rails | Power tab On / Idle / Off with a multimeter on each rail | Voltages match; measured current ≈ the Power budget |
| Servos | Servos tab sweep with the linkage disconnected | Full travel, endpoints respected, no jitter |
| Camera timeout | Set timeout to 1 min, start recording | Stops at 1:00, the trigger fires, the camera rail idles |
| Beeper | System tab test buttons | Audible; locator pattern recognisable |
| OSD | Upload the font (OSD tab → Analog font), goggles on | Font, logo and all three profiles look like the preview |
| Triggers | "Run now" on each trigger | The actions happen |

- **Exit:** a full injected flight on the bench lights the pyro bulbs, switches rails and OSD profiles, and stops the camera exactly as the simulator does.

## Stage 5 — Radio (2–3 days)

- **ELRS:** check the Telemetry tab sensor table against EdgeTX "Discover sensors" on the radio. Every value must match.
- **ELRS range test:** walk away with the rocket in its airframe, and log RSSI and LQ against distance.
- **LoRa:** build a ground receiver that decodes `shared/lora.js` packets. Do a range test on a hill or from a car: sight line ≥ 2× your expected apogee distance, with packets decoded and the CRC OK.
- **Exit:** both links work at twice the expected distance.

## Stage 6 — Ground tests (1 day at the field)

- **Ejection test:** do a ground ejection test with the real charges, fired through the FC's own test fire. Confirm the chutes come out and the shear pins break.
- **Full pre-flight rehearsal:** run the Pre-flight tab to GO, then arm, wait 10 minutes, and disarm. Check the log is complete and the recording timeout behaves.

## Stage 7 — Flights

1. **Passenger flight** on a small motor with **motor ejection** and **pyro dry run** on (Flight & recovery → Bench safety → Dry run). The FC logs "would fire" at the moments it would have deployed. Compare those times with the motor ejection and the log.
2. **Backup flight:** the FC fires the drogue at apogee, with motor ejection timed 1–2 s later as backup.
3. **Dual deploy:** drogue at apogee, main at altitude, no motor backup.
4. **Telemetry flight:** LoRa and ELRS on, recording timeout set, the full trigger set.

After every flight, open the log in the Logs tab, export it, and replay it through Stage 3 injection. Each real flight then becomes a permanent regression test.

## Running the checks

| Command | What it checks |
|---|---|
| `npm test` | 45 unit and simulator tests: protocol, flight logic, presets, font, flasher |
| `npm run conformance -- --sim --flight` | The conformance runner against the simulator, plus a full mission |
| `npm run conformance -- --port …` | The real board against the configurator contract |
