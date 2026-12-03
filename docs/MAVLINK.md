# MAVLink

With the radio link set to **MAVLink** (Radio link tab, or `LINK_MODE_MAVLINK`), the FC
speaks MAVLink 2 on the link UART. That works with:

- **ExpressLRS in MAVLink mode** (ELRS 3.5+): the receiver on the link UART, the ground side
  through the TX module's USB or its backpack
- **SiK / RFD900** telemetry radios
- a USB-serial adapter, for bench testing

On the ground, use the configurator's Ground station (Links › MAVLink radio), or any
MAVLink ground station such as QGroundControl or Mission Planner.

The FC is system 1, component 1, vehicle type `MAV_TYPE_ROCKET`. It sends MAVLink 2 and
reads MAVLink 1 and 2.

## Setup

**ExpressLRS**
1. Flash the receiver and TX module with ELRS 3.5 or newer.
2. Receiver options: **Serial Protocol = MAVLink**. Wire it to the link UART (receiver TX →
   FC R pad, RX → T pad).
3. FC: Radio link tab › Radio = MAVLink, Save, reboot. Default baud 460800.
4. Ground: set the TX module to MAVLink mode and connect its USB (or the backpack's WiFi) to the
   ground station.

**SiK / RFD900**: set both radios to the same air rate and net ID, and the FC-side radio's
serial speed to 460800, or change the FC to match with `linkbaud 57600` in the CLI (until
reboot).

The telemetry rate (Radio link tab, `TLM_BPS`) defaults to 1500 B/s. When the radio reports
its buffer filling up (RADIO_STATUS `txbuf` under 50 %), the FC slows down by itself.

## Telemetry

| Message | Rate in flight / on the ground | Contents |
|---|---|---|
| HEARTBEAT | 1 Hz | `custom_mode` = flight state (0 boot, 1 calibrating, 2 pad, 3 boost, 4 coast, 5 descent, 6 landed), armed flag |
| SYS_STATUS | 1 Hz | Sensors present / healthy, CPU load, battery voltage |
| ATTITUDE | 10 / 4 Hz | Roll, pitch, yaw and rates |
| GLOBAL_POSITION_INT | 5 / 2 Hz | GPS position, altitude above the pad, vertical speed |
| GPS_RAW_INT | 2 / 1 Hz | Fix, satellites, HDOP |
| VFR_HUD | 10 / 2 Hz | Altitude, climb rate, ground speed |
| ALTITUDE | 5 / 1 Hz | Altitude above the pad |
| SCALED_PRESSURE | 1 Hz | Baro pressure and temperature |
| BATTERY_STATUS | 0.5 Hz | Battery voltage and remaining |
| EXTENDED_SYS_STATE | 1 Hz | On ground / taking off (boost) / in air / landing (descent) |
| HOME_POSITION | 0.2 Hz | Pad position, once known |
| SYSTEM_TIME | 0.2 Hz | GPS time |
| NAMED_VALUE_FLOAT | 2 / 1 Hz, rotating | `MAXALT`, `MAXVEL`, `MAXACC`, `PADDIST` |
| NAMED_VALUE_INT | 2 / 1 Hz, rotating | `PHASE`, `LOGPCT`, `REC`, `OUTPUTS` (bit mask), `FLAGS` |
| STATUSTEXT | on each event | Launch, apogee, landing, recording, command results |

A ground station can change any of these rates with `MAV_CMD_SET_MESSAGE_INTERVAL`.

## Commands

`COMMAND_LONG` or `COMMAND_INT`, answered with `COMMAND_ACK` (accepted, denied, or
unsupported). A retry with `confirmation` > 0 is acknowledged again without running twice.

| Command | Params | Does |
|---|---|---|
| `MAV_CMD_COMPONENT_ARM_DISARM` (400) | p1 = 1 arm, 0 disarm | Arm (launch ready, starts recording) on the pad; disarm on the ground |
| `MAV_CMD_VIDEO_START_CAPTURE` (2500) / `STOP` (2501) | | Start / stop recording |
| `MAV_CMD_LOGGING_START` (2510) / `STOP` (2511) | | Force high-rate logging on / off |
| `MAV_CMD_DO_SET_RELAY` (181) | p1 = output − 1, p2 = 1 on / 0 off | Power board output |
| `MAV_CMD_PREFLIGHT_CALIBRATION` (241) | p3 = 1 zero altitude, p5 = 1 recalibrate IMU | On the pad |
| `MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN` (246) | p1 = 1 | Reboot, on the ground |
| `MAV_CMD_REQUEST_MESSAGE` (512) | p1 = message id | Send that message now (p1 = 0 works as a ping) |
| `MAV_CMD_REQUEST_AUTOPILOT_CAPABILITIES` (520) | | AUTOPILOT_VERSION (firmware version, board UID) |
| `MAV_CMD_SET_MESSAGE_INTERVAL` (511) | p1 = message id, p2 = interval µs (−1 off, 0 default) | |
| `MAV_CMD_USER_1` (31010) | p1 = 1 on, 0 off | Locator beeper |
| `MAV_CMD_USER_2` (31011) | p1 = 23294 (0x5AFE) | Erase the log, on the ground |
| `MAV_CMD_USER_3` (31012) | p1 = 23294 (0x5AFE) | Start a simulated flight, on the pad |

The FC answers `MISSION_REQUEST_LIST` with an empty mission, so ground stations don't wait.

## Parameters

The FC's settings are MAVLink parameters (all `REAL32`). `PARAM_SET` checks the value,
applies it and saves it; a refused value comes back unchanged with a STATUSTEXT saying why.

| Name | Meaning |
|---|---|
| `LAUNCH_ACC_G` | Launch: axial acceleration (g) |
| `LAUNCH_HOLD_MS` | …held for this long |
| `LAUNCH_ALT_M` | Baro backup launch detection: altitude |
| `BURNOUT_ACC_G` | Burnout below this acceleration |
| `APOGEE_LOCK_MS` | No apogee before this long after launch |
| `LANDED_VEL` | Landed below this speed (m/s) |
| `LANDED_HOLD_S` | …for this long |
| `ARM_CHAN`, `FINDME_CHAN` | Switch channels (0 none, 5–16) |
| `AUTO_ARM` | Arm by itself once calibrated |
| `BATT_CELLS` | Cells, 0 = detect |
| `BATT_LOW_V` | Low-battery warning per cell |
| `VBAT_SCALE` | Voltage divider (Betaflight `vbat_scale`) |
| `GPS_RATE_HZ` | GPS navigation rate |
| `LOG_FLIGHT_HZ`, `LOG_PAD_HZ` | Log rates |
| `LOG_PRE_MS` | Pre-launch history kept |
| `TLM_BPS` | MAVLink telemetry budget (bytes/s) |

## Switches

ELRS in MAVLink mode sends the sticks and switches as `RC_CHANNELS_OVERRIDE`. The arm and
find-me switches (Radio link tab) and switch programs use them. LoRa carries no RC channels.

## For developers

The message structs are generated from pymavlink's `common` dialect:

```sh
pip install pymavlink
python3 firmware/tools/gen_mavlink.py
```

That writes `firmware/lib/RocketCore/src/mavlink_msgs.h` and `web/src/shared/mavlink-msgs.js`.
The firmware side is `firmware/src/mav_link.cpp`; the web side is `web/src/shared/mavlink.js`
and `mavrocket.js`. Tests check frames byte for byte against pymavlink.
