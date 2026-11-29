# PRS-FC

A rocket flight computer built on a **Foxeer H743** FPV flight controller, with a Betaflight-style configurator that runs entirely in the browser. The Foxeer H743 is the only supported board.

```
firmware/   Foxeer H743 firmware (PlatformIO): ProjectRocketship-3 flight core (sensors, Kalman,
            ELRS/CRSF link, DJI OSD, 16 MB log) + I/O core + MSP bridge to the configurator
radio/      EdgeTX scripts: TX16S <-> PC bridge for the ELRS link (two-way)
lora/       LoRa radios: two Heltec V3 (rocket + ground), the main link. Flash from the web flasher
ground/     older LoRa ground receiver (CircuitPython, RP2040 + RFM95), 'P'/'K' packet format
web/        Browser configurator (Vite, vanilla JS, three.js, Leaflet)
  src/shared/   Protocol, telemetry layout, config defaults, OSD, log format (shared by UI + sim)
  src/sim/      Simulated flight computer + rocket physics (runs in a Web Worker)
  src/core/     Web Serial / simulator transports and the FC client
  src/tabs/     One file per tab
  src/flasher/  Intel HEX parser and STM32 DfuSe (WebUSB) flasher
  test/         node --test suite (protocol, full simulated flight, presets, flasher)
docs/
  testing-checklist.html    145 tests: how to run each and what you should see (open in a browser)
  TEST_PLAN.md              Stage-by-stage plan from simulator to flight
  SETUP.md                  Foxeer H743 wiring, ELRS / EdgeTX settings, DJI setup, pre-flight checklist
  GROUND_STATION.md         Links (USB / LoRa / ELRS), uplink commands, video capture, layout
  IO.md                     Motor pads as GPIO, DVR trigger, NeoPixels, DEBUGLEDINPUT, Programmer
  PROTOCOL.md               Wire protocol the firmware must speak
  FIRMWARE_INTEGRATION.md   How the Foxeer firmware maps onto the configurator, and what's left
```

## Run it

```sh
cd web
npm install
npm run dev        # http://localhost:5173
npm test           # 63 tests, ~1 s
npm run conformance -- --sim --flight   # firmware contract check (use --port for a real board)
npm run build      # static site in web/dist, host anywhere (HTTPS needed for Web Serial)

cd ../firmware
~/.platformio/penv/bin/pio run          # build the Foxeer H743 firmware
make -C test/host                       # flight-core tests + configurator bridge check
cd ../web && npm run firmware:release   # offer the build in the web flasher
```

Needs Node 18+ (`npm run dev` tells you if your shell picks up an older one; with nvm, `nvm use system`). Use Chrome or Edge on desktop. Web Serial and WebUSB are Chromium-only. The simulator works in any browser.

Click **Open simulator** to drive every tab against a virtual rocket. On the Ground station tab, arm, press **Launch**, and watch it fly a G80 to about 550 m with dual deploy. The simulator speaks the same binary protocol over the same client code as real hardware, so nothing in the UI is faked.

## Layout

The sidebar is grouped by what you're doing:

| Group | Tabs |
|---|---|
| Fly | **Ground station** (movable widgets, USB / LoRa / ELRS links, video), Pre-flight (Checklist · Board setup) |
| Flight logic | Flight & recovery, **Programmer** (every automatic behaviour, including the defaults) |
| Radio & video | Link (Receiver · Telemetry), Camera & VTX, OSD (Layout · Analog font) |
| Hardware | Sensors (IMU · Barometer · GPS), Ports & modules, **Pin I/O** (the only pin picker), Power, Outputs (Servos · LEDs · Beeper) |
| Data & tools | Blackbox (Logs · Logging setup), CLI, Firmware flasher |

**One place for each decision.**
- **Pins:** chosen only on Pin I/O. Other tabs show the assigned pin with a "Change in Pin I/O" link.
- **Automatic behaviour:** everything lives in the Programmer as ordinary, editable default programs. That covers starting recording on arm, the DVR following recording, what the switches do, the locator beeper, armed and landed LEDs, and VTX pit mode.
- **Inline lists:** Camera, Link, LEDs and Beeper each show their related programs with on/off toggles.
- **Safety exceptions:** pyro channels and the arm switch are deliberately not programmable.

**Light / dark.** The sun/moon button in the header switches themes, and the choice is remembered. Charts use a separately validated palette for each theme.

**Setup issues.** `src/core/issues.js` checks the whole configuration for problems: pin conflicts, missing UARTs, unsafe pyro settings, triggers pointing at removed rails, and so on. The problems appear in three places, all from the same source:
- the bell in the header, grouped by tab, with one-click fixes
- a bar at the top of the affected tab
- the Pre-flight check

Toasts only confirm what you just did. The full history lives under the bell's Activity tab.

**OSD profiles.** There are three layouts: Pad, Flight and Recovery. The FC switches between them by flight phase (the default mapping is editable), by a 3-position TX switch, or by a fixed choice. A trigger can also force one, and that holds until the next arm. "Show on FC" previews a profile on the goggles while you're on the bench.

**Analog OSD font.** The font is generated in the browser from Inter, a bundled Helvetica-style typeface, or from any font installed on your machine or uploaded as a file. You can tune weight, size, width, stroke, outline, offset, lowercase style and the slashed zero, edit any glyph pixel by pixel, design a boot logo from text or an image, import or export Betaflight `.mcm` files, and upload the font to the flight computer. In analog mode the layout preview draws with the real font, pixel for pixel.

**⌘K / Ctrl K** opens the command palette. Use it to jump to a tab, or to arm, save, record, idle, or launch the simulator.

## Status

- **Board:** Foxeer H743 only. Pins come from `firmware/include/board.h` and the board's own Betaflight config (motor/timer pads). Other targets were removed.
- **Firmware:** the ProjectRocketship-3 flight computer, bench-verified on the real board. It covers:
  - IMU, baro and flash
  - launch, apogee and landing detection
  - simulated flight through the real firmware
  - the ELRS link at 0 % frame loss
  - DFU from the console

  Still untested on hardware: GPS, the DJI OSD, battery power and range (see `docs/SETUP.md`).
- **Configurator ↔ firmware:** USB carries MSP v2 next to the text console (`firmware/src/msp_host.cpp`):
  - working: live telemetry, commands, CLI, logs and reboot-to-DFU
  - read-only: settings are compiled in (`firmware/include/config.h`), and the UI says so
  - not implemented in the firmware: pyro, power rails, servos and VTX control
  - not yet tested on the board: the bridge itself. It passes the PC harness (`make -C firmware/test/host msp`). Run `npm run conformance -- --port …` once the board is plugged in.
- **LoRa (main link):** two Heltec V3 radios (`lora/`) carry the firmware's full telemetry frames down (~0.8 kB/s by default) and every radio command up, each one ACKed. The web flasher flashes and configures both.
- **ELRS (benched):** the same frames through the EdgeTX bridge in `radio/` with `LINK_MODE_CRSF`.
- Map tiles load from openstreetmap.org. Without internet access the map shows a grid and the track still draws.
