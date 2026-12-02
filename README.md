# PRS-FC

Rocket flight computer firmware for the **Foxeer H743** FPV flight controller, with a
browser-based configurator and ground station.

**Configurator:** https://sjacksonhodum.github.io/prs-fc/ (Chrome or Edge on desktop)

## Features

- Launch, burnout, apogee and landing detection (Kalman filter on baro + IMU)
- 16 MB flash log: 1 kHz IMU in flight, GPS, baro, power and system state
- LoRa telemetry and commands through two Heltec V3 boards (tens of km line of sight)
- ExpressLRS telemetry through an EdgeTX radio as an alternative link
- OSD for DJI O3/O4/Vista (MSP DisplayPort) and analog (on-board AT7456E), with pad/flight/recovery profiles
- Five switched outputs through the PRS power board, with "on while recording" control
- Configurator: live sensors, ground station with map and video, log viewer (CSV/JSON/KML export),
  OSD and font editor, CLI, and a firmware flasher for the FC and both radios
- Built-in simulator: every tab works against a simulated rocket, no hardware needed

## Supported boards

| Board | Status |
|---|---|
| Foxeer H743 | Supported |
| Other STM32H7 flight controllers | Planned next |
| STM32F7 / F4 flight controllers | Planned |

More boards will be added. To ask for one, use **Request a board** in the configurator or
open a [board request](https://github.com/sjacksonhodum/prs-fc/issues/new?template=board-request.yml).
To port the firmware yourself, see [docs/PORTING.md](docs/PORTING.md).

## Getting started

1. Wire the board: [docs/SETUP.md](docs/SETUP.md)
2. Open the configurator, go to **Firmware flasher**, and flash the flight computer
   (hold BOOT while plugging in the first time).
3. Flash the two LoRa radios from the same tab: [lora/README.md](lora/README.md)
4. Connect and work through **Pre-flight**.

To look around first, open the configurator and click **Simulator**.

## Repository

| Folder | Contents |
|---|---|
| [`firmware/`](firmware/) | Foxeer H743 firmware (PlatformIO) |
| [`lora/`](lora/) | Heltec V3 rocket and ground radio firmware |
| [`web/`](web/) | Configurator and ground station (Vite, plain JS) |
| [`radio/`](radio/) | EdgeTX scripts for the ELRS link |
| [`stats/`](stats/) | Optional anonymous usage stats (Cloudflare Worker) |
| [`ground/`](ground/) | Legacy RP2040 + RFM95 ground receiver |
| [`docs/`](docs/) | Setup, ground station, I/O, protocol and porting docs |

## Development

```sh
cd web && npm install && npm run dev     # http://localhost:5173
cd firmware && pio run                   # build the FC firmware
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for tests, releases and deployment.

## Safety

This is hobby software for amateur rocketry. The firmware has no pyro output. Test on the
bench and with the simulator before flying, follow your local rocketry code and radio
regulations, and never rely on it for anything where a failure could hurt someone.
