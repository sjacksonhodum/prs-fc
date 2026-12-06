# Development

## Requirements

- Node 22 (18+ works for the configurator)
- PlatformIO (`pip install platformio`, or the VS Code extension)
- Chrome or Edge for Web Serial / WebUSB
- Optional: `pip install pymavlink` to regenerate the MAVLink definitions

## Configurator

```sh
cd web
npm install
npm run dev          # http://localhost:5173
npm test             # unit, protocol, MAVLink and simulated-flight tests
npm run build        # static site in web/dist, with the offline service worker
npm run conformance -- --sim --flight             # firmware contract check against the simulator
npm run conformance -- --port /dev/tty.usbmodem1  # same against a real board (npm i -D serialport)
```

`src/` layout:

| Folder | Contents |
|---|---|
| `core/` | FC client, transports, ground station hub, updates, diagnostics, usage stats |
| `shared/` | Protocols (MSP, MAVLink, LoRa frames), telemetry layout, config defaults, log formats, OSD, VTX table, range maths |
| `sim/` | Simulated flight computer and rocket physics |
| `tabs/` | One file per tab |
| `flasher/` | STM32 DFU (WebUSB), ESP32 flashing, Intel HEX |
| `ui/` | Components, charts, map, replay, range test, theme, preferences, offline app |

The simulator speaks the same protocols as the firmware, so the UI is the same code for both.

## Firmware

```sh
cd firmware
pio run                  # build every board (foxeer_h743 and the generic_* envs)
pio run -e foxeer_h743 -t upload   # flash over DFU
pio device monitor       # console at 115200, type "help"
make -C test/host        # flight core, MAVLink, SmartAudio, MSP bridge and generic board-config tests
```

### Testing the flight core on real flights

`tools/replay/replay.py` runs real Eggtimer Nano logs from the
[Altimeter Cloud API](https://www.altimetercloud.com/api/) through the flight core
(`lib/RocketCore`), barometer only and barometer + accelerometer, and compares launch, apogee
and the altitude estimate with the raw data and the Nano's filter. Logs are downloaded on demand
into `tools/replay/.cache`; nothing is committed.

```sh
python3 tools/replay/replay.py                # the flights from the rocketryforum.com thread
python3 tools/replay/replay.py 3167 --plot    # plot_3167.png in the cache folder
```

Run it after changing anything in `flight.cpp`. Thanks to Neil Bowen (Altimeter Cloud) for
running the filter against these logs and posting the results.

`include/config.h` holds the defaults; users change most settings from the configurator
(`src/settings.cpp`), and they're saved in the MCU's flash.

## LoRa radios

```sh
cd lora
pio run -e heltec_rocket -t upload
pio run -e heltec_ground -t upload
```

## Versions

One version number covers the firmware, both radios and the configurator. `VERSION` holds the
next release. A build from a commit tagged `v<VERSION>` is that version (`0.2.0`); anything
else is a dev build (`0.2.0-dev.5+abc1234`), which sorts after `0.1.0` and before `0.2.0`.
`scripts/version.py` and `web/scripts/version.mjs` compute it.

## Changelog

`CHANGELOG.md` is the user-facing list of changes. The configurator shows it under Settings ›
What's new and uses it in the update notice; each GitHub release uses its section as release
notes. Add a line under `## [Unreleased]` with every user-visible change, in plain words.

## Releasing

1. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [0.2.0] - 2027-01-15` (today's date)
   and start a new empty `## [Unreleased]` above it.
2. Make sure `VERSION` says `0.2.0`. Commit.
3. Tag and push: `git tag v0.2.0 && git push origin v0.2.0`.
4. The Release workflow builds every board and both radios, runs the tests, and publishes a
   GitHub release with the changelog section as notes. Pages then lists it in the flasher as
   the stable build, and connected users see the update notice.
5. Bump `VERSION` to the next version (`0.3.0`) and commit.

## Deploying the configurator

`.github/workflows/pages.yml` builds the firmware for every board env in
`firmware/platformio.ini` and both radios, runs all tests, and publishes `web/` to GitHub Pages
on every push to `main`. The flasher lists the newest stable release and the current dev
build. Pull requests get the same build and tests without deploying.

Usage stats are off unless the `STATS_URL` repository variable is set. See
[stats/README.md](../stats/README.md).

## Protocols

- USB: [PROTOCOL.md](PROTOCOL.md) (MSP v2)
- Radio, MAVLink: [MAVLINK.md](MAVLINK.md). Message structs are generated:
  `python3 firmware/tools/gen_mavlink.py` (needs pymavlink). Tests compare frames byte for byte
  with pymavlink in C++ and JS
- Radio, LoRa: `firmware/lib/RocketCore/src/rocket_proto.h`, mirrored in
  `web/src/shared/prs3.js`; `web/test/prs3.test.js` uses byte vectors from the C++ encoder
- VTX: SmartAudio, `firmware/lib/RocketCore/src/smartaudio.h`

## Adding a board

Most boards need only a target file in `targets/`: see [CUSTOM_TARGETS.md](CUSTOM_TARGETS.md).
`npm test` and `npm run build` (in `web/`) check every target file; `npm run targets` on its
own. Target submissions arrive as issues labelled `board target`: copy the JSON into
`targets/<id>.json`. New MCUs and drivers: [PORTING.md](PORTING.md). Board requests from the configurator arrive as GitHub issues
(label `board request`) or, without a GitHub account, on the stats dashboard.

## Not in the firmware yet

The configurator and simulator support these; the Foxeer firmware does not:

- Pyro channels (needs hardware with an arming switch and continuity sense)
- Servos and IRC Tramp VTXs
- GPS satellite list
- NeoPixels alongside the radio link (needs a DMA driver)
- A high-g accelerometer for motors above ±16 g
- Settings for programs, LEDs, recording timeout and GPIO (still the compiled-in defaults)
