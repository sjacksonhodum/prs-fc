# PRS-FC

Rocket flight computer firmware for FPV flight controllers (**Foxeer H743**, and STM32F4 /
F7 / H7 boards through the generic firmwares), with a
browser-based configurator and ground station.

**Configurator:** https://sjacksonhodum.github.io/prs-fc/ (Chrome or Edge on desktop; works
offline once opened)

## Features

- Launch, burnout, apogee and landing detection (Kalman filter on baro + IMU)
- 16 MB flash log: 1 kHz IMU in flight, GPS, baro, power and system state
- Radio link, either:
  - **LoRa** through two Heltec V3 boards: telemetry and commands, tens of km line of sight
  - **MAVLink** for ExpressLRS (MAVLink mode) and SiK / RFD900 radios, also readable by
    QGroundControl and Mission Planner
- OSD for DJI O3/O4/Vista (MSP DisplayPort) and analog (on-board AT7456E), with pad / flight /
  recovery profiles
- SmartAudio VTX control with a Betaflight-style VTX table
- Five switched outputs through the PRS power board, with "on while recording"
- Settings changed from the configurator and saved on the board, no rebuild needed
- Configurator: live sensors, ground station with map, video and a range test, log viewer
  with flight replay, OSD and font editor, CLI, firmware flasher for the FC and both radios
  with update notices
- Built-in simulator: every tab works against a simulated rocket, no hardware needed

## Supported boards

| Board | Status |
|---|---|
| Foxeer H743 | Supported |
| STM32F405, F411, F722, F745, H743 boards | Generic firmware + your pin map ([custom boards](docs/CUSTOM_TARGETS.md)); not flight-tested yet |
| Community board targets | Listed in the flasher once submitted ([targets/](targets)) |

Got one working? **Ports & modules → Board pins → Submit as target** adds it for everyone.

To ask for a board, use **Request a board** in the configurator or open a
[board request](https://github.com/sjacksonhodum/prs-fc/issues/new?template=board-request.yml).
To port the firmware yourself, see [docs/PORTING.md](docs/PORTING.md).

## Getting started

1. Wire the board: [docs/SETUP.md](docs/SETUP.md)
2. Open the configurator, **Firmware flasher**, and flash the flight computer (hold BOOT while
   plugging in the first time).
3. Set up the radio link: LoRa radios ([lora/README.md](lora/README.md)) or MAVLink
   ([docs/MAVLINK.md](docs/MAVLINK.md)).
4. Connect and work through **Pre-flight**.

To look around first, open the configurator and click **Simulator**.

## Documentation

| | |
|---|---|
| [SETUP](docs/SETUP.md) | Hardware, wiring, flashing, settings, pre-flight |
| [GROUND_STATION](docs/GROUND_STATION.md) | Links, rocket control, range test, video |
| [MAVLINK](docs/MAVLINK.md) | MAVLink messages, commands and parameters |
| [IO](docs/IO.md) | Pins, DVR trigger, programs |
| [PROTOCOL](docs/PROTOCOL.md) | The configurator's USB protocol |
| [CUSTOM_TARGETS](docs/CUSTOM_TARGETS.md) | Running on your own F4/F7/H7 board; submitting it as a target |
| [PORTING](docs/PORTING.md) | New MCUs, drivers and board hardware |
| [DEVELOPMENT](docs/DEVELOPMENT.md) | Building, testing, releasing |
| [CHANGELOG](CHANGELOG.md) | What each version changed |

## Repository

| Folder | Contents |
|---|---|
| [`firmware/`](firmware/) | Flight controller firmware (PlatformIO) |
| [`lora/`](lora/) | Heltec V3 rocket and ground radio firmware |
| [`web/`](web/) | Configurator and ground station (Vite, plain JS) |
| [`stats/`](stats/) | Optional anonymous usage stats (Cloudflare Worker) |
| [`ground/`](ground/) | Legacy RP2040 + RFM95 ground receiver |
| [`docs/`](docs/) | Documentation |

## Contributing

Bug reports: **Settings › Report a bug** in the configurator, or a
[GitHub issue](https://github.com/sjacksonhodum/prs-fc/issues/new?template=bug-report.yml).
Code and board ports: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Safety

This is hobby software for amateur rocketry. The firmware has no pyro output. Test on the
bench and with the simulator before flying, follow your local rocketry code and radio
regulations, and never rely on it for anything where a failure could hurt someone.
