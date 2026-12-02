# Development

## Requirements

- Node 18+ (22 recommended)
- PlatformIO (`pip install platformio`, or the VS Code extension)
- Chrome or Edge for Web Serial / WebUSB

## Configurator

```sh
cd web
npm install
npm run dev          # http://localhost:5173
npm test             # unit, protocol and simulated-flight tests
npm run build        # static site in web/dist
npm run conformance -- --sim --flight             # firmware contract check against the simulator
npm run conformance -- --port /dev/tty.usbmodem1  # same against a real board (npm i -D serialport)
```

`src/` layout:

| Folder | Contents |
|---|---|
| `core/` | FC client, serial and simulator transports, ground station hub, usage stats |
| `shared/` | Protocol, telemetry layout, config defaults, log formats, OSD (shared with the simulator) |
| `sim/` | Simulated flight computer and rocket physics (Web Worker) |
| `tabs/` | One file per tab |
| `flasher/` | STM32 DFU (WebUSB), ESP32 flashing, Intel HEX |
| `ui/` | Components, charts, map, theme, preferences |

The simulator speaks the same binary protocol as the firmware, so the UI is the same code for both.

## Firmware

```sh
cd firmware
pio run                  # build
pio run -t upload        # flash over DFU
pio device monitor       # console at 115200, type "help"
make -C test/host        # flight core and MSP bridge tests on the PC
```

Settings are compiled in from `include/config.h`. Power board and OSD settings can also be
changed from the configurator and are saved in the MCU's flash.

## LoRa radios

```sh
cd lora
pio run -e heltec_rocket -t upload
pio run -e heltec_ground -t upload
```

## Releasing firmware

Nothing to do by hand: the Pages workflow builds every board env in
`firmware/platformio.ini` and both radios on each push to `main`, and the web flasher
offers those builds, versioned by `git describe`. Pull requests get the same build and
tests as a check, without deploying.

To try the flasher with local builds:

```sh
cd firmware && pio run
cd ../lora && pio run
cd ../web && npm run firmware:release && npm run dev
```

## Deploying the configurator

`.github/workflows/pages.yml` builds the firmware, runs all tests, and publishes `web/` to
GitHub Pages on every push to `main`. One-time setup: repository **Settings → Pages → Source: GitHub Actions**.

Usage stats are off unless the `STATS_URL` repository variable is set. See
[stats/README.md](../stats/README.md).

## Protocol

[PROTOCOL.md](PROTOCOL.md) describes the USB protocol (MSP v2). The radio frame formats are
in `firmware/lib/RocketCore/src/rocket_proto.h` and mirrored in `web/src/shared/prs3.js`
and `firmware/tools/ground/rocket_protocol.py`; `web/test/prs3.test.js` checks the web
decoder against byte vectors from the C++ encoder.

## Adding a board

See [PORTING.md](PORTING.md). Board requests from the configurator arrive as GitHub issues
(label `board request`) or, without a GitHub account, on the stats dashboard.

## Not implemented in firmware yet

The configurator and simulator support these; the Foxeer firmware does not:

- Writable config for most sections (only power board and OSD are saved)
- Pyro channels (needs hardware with an arming switch and continuity sense)
- Servos and VTX control
- GPS satellite list
- NeoPixels alongside the radio link (needs a DMA driver)
- A high-g accelerometer for motors above ±16 g
