# PRS-FC wire protocol (API 1.0)

Transport: USB VCP (or any UART set to MSP) at 115200 baud. Framing is standard **MSP v2**, so existing MSP parsers in Betaflight/INAV-derived code can be reused:

```
'$' 'X' <dir> <flag u8> <cmd u16le> <size u16le> <payload…> <crc8>
dir: '<' host→FC, '>' FC→host, '!' error reply (payload = utf-8 message)
crc8: DVB-S2 (poly 0xD5) over flag, cmd, size and payload
```

Every request gets exactly one reply with the same `cmd`. Max payload 16 KB. The source of truth is `web/src/shared/msp.js` and `web/src/shared/constants.js`.

**Foxeer H743 firmware** (`firmware/src/msp_host.cpp`) shares the USB port with its text console: a frame starts with `$X`, anything else is a console line. It differs from the simulator as follows:
- FC_INFO has `configWritable: false`
- CONFIG_GET returns only the sections it owns, and the client merges them onto its defaults
- CONFIG_SET / SAVE / DEFAULTS reply with an error
- LOG_LIST has one log in format `prs3-logrec64`: raw 64-byte records, `firmware/lib/RocketCore/src/logrec.h`, converted by `web/src/shared/prs3.js`
- requests over 1 KB are refused

See `FIRMWARE_INTEGRATION.md`.

## Commands (0x5000 block)

| ID | Name | Request | Reply |
|---|---|---|---|
| 0x5001 | FC_INFO | – | JSON `{name, fw, api, board, boardLabel, mcu, uid, build, sim}` |
| 0x5002 | TELEMETRY | – | binary frame (below). Also pushed unsolicited at the stream rate |
| 0x5003 | STREAM_SET | u16 Hz (0 = off) | empty |
| 0x5004 | GPS_SV | – | JSON `[{id, gnss, cno, used, elev, azim}]` |
| 0x5006 | DOWNLINK | – | JSON `{crsf:{enabled, slotHz, linkUp, frames:{gps\|battery\|…:{count, rateHz, ageMs, hex}}}, lora:{enabled, count, rateHz, ageMs, hex, bytes, airtimeMs}}`, where `hex` is the last frame exactly as transmitted |
| 0x5005 | STATUS | – | JSON `{armingBlockers[], vtx, buzzer, gpsRateHz, osdMessage, osdProfile, osdOverride, osdFont, ledOverrides[], ioEdges[], dvrState, home, systemIdle, uptimeMs, pendingTriggers[], soc, logActive}` |
| 0x5010 | CONFIG_GET | utf-8 section name, or empty for all | JSON |
| 0x5011 | CONFIG_SET | JSON `{section, data}` (whole section) | JSON `{ok}` (RAM only) |
| 0x5012 | CONFIG_SAVE | – | JSON `{ok}` (write to flash/EEPROM) |
| 0x5013 | CONFIG_DEFAULTS | – | JSON `{ok}` (restore and save) |
| 0x5020 | COMMAND | JSON `{cmd, …}` | JSON `{ok, msg}` |
| 0x5021 | EVENT | – | pushed: JSON `{t, level, code, msg}` |
| 0x5030 | LOG_LIST | – | JSON `{used, total, active, logs:[{id, name, created, size, durationS, maxAlt}]}` |
| 0x5031 | LOG_READ | u16 id, u32 offset, u16 len (≤ 8192) | raw bytes |
| 0x5032 | LOG_ERASE | u16 id (0xFFFF = all) | JSON `{ok}` |
| 0x5040 | CLI | utf-8 line | utf-8 output |
| 0x5050 | REBOOT | u8 mode (0 normal, 1 DFU bootloader) | empty, then reset |
| 0x5060 | OSD_FONT_WRITE | u8 char code + 54 bytes (MAX7456 packed, 2 bits per pixel: 00 black, 10 white, 01 transparent) | empty. Error while armed. Write to the chip's NVM |
| 0x5070 | RADIO_PT | bytes for the rocket LoRa radio (≤ 1024) | the bytes the radio sent since the last call. Telemetry to the radio pauses until 4 s after the last call. Refused in flight and unless `LINK_MODE_LORA`. Radio commands are text lines starting `@PRS ` (`lora/src/common/console.h`) |
| 0x5071 | RADIO_BRIDGE | (empty) | empty ack, then USB becomes a plain serial link to the rocket radio (both directions, no MSP, no console, no telemetry) until the host sends `\n@@PRS-BRIDGE-END@@\n`, 30 s pass with no USB bytes, or the rocket is in flight. Used for radio settings and firmware updates; RADIO_PT is the fallback for older firmware |
| 0x50F0 | SIM | simulator only | – |

COMMAND `cmd` values: `arm` (rejected with a reason if pre-arm checks fail), `disarm` (rejected in flight unless `flight.disarmInFlight`), `rail {rail, state}`, `rail_all {state}`, `record {state}`, `log {state}`, `marker {text}`, `system_idle`, `system_wake`, `vtx {mode}`, `buzzer {pattern}`, `calibrate_acc`, `zero_baro`, `set_home`, `pyro_test {channel}`, `trigger_test {id}`, `gpio {id, state: on|off|toggle|pulse}`, `led {target: 'all'|n, effect, color, seconds}`, `dvr {state: start|stop|toggle|assume_on|assume_off}`, `osd_profile {profile|null}` (force a profile until the next arm, null returns to automatic), `servo_test {id, us|null}` and `servo_sweep {id}` (both rejected while armed), and `servo_release`.

Event `level` is one of `event` (flight / trigger events), `trigger` (a trigger ran), `info`, `warn`, `error`.

## Telemetry frame (`TELEMETRY`, 220 bytes, little-endian, packed)

Defined field by field in `web/src/shared/telemetry.js` (`TELEMETRY_FIELDS`). In order:

`t u32 ms` · `phase u8` · `flags u8` · `sensEnabled u16` · `sensPresent u16` · `sensOk u16` · `q f32×4 (w,x,y,z)` · `gyro f32×3 °/s` · `acc f32×3 g` · `mag f32×3 G` · `pressure f32 Pa` · `baroTemp f32 °C` · `alt f32 m AGL` · `vspeed f32 m/s` · `lat i32 deg·1e7` · `lon i32 deg·1e7` · `gpsAlt f32 m` · `gspeed f32 m/s` · `course f32 °` · `fix u8` · `sats u8` · `hdop u16 ×100` · `vbat f32 V` · `current f32 A` · `mah f32` · `rssi i8 dBm` · `lq u8 %` · `snr i8 dB` · `rfMode u8` · `ch u16×16 µs` · `rails u8×8 (0 off, 1 idle, 2 on)` · `pyroCont u8 bits` · `pyroFired u8 bits` · `recElapsed u32 ms` · `recRemain u32 ms` · `logUsed u32` · `logTotal u32` · `maxAlt f32` · `maxVel f32` · `maxAcc f32` · `tFlight u32 ms` · `cpu u8 %` · `loopHz u16` · `mcuTemp f32` · `servo u16×8 µs (0 = no pulse)` · `ioIn u8` (stretched input levels) · `ioOut u8` · `dvr u8` (bit0 believed recording, bit1 line held low, bit2 status mismatch)

- **Phases**: 0 SAFE, 1 PAD, 2 BOOST, 3 COAST, 4 APOGEE, 5 DROGUE, 6 MAIN, 7 LANDED
- **Flags**: 1 ARMED, 2 FAILSAFE, 4 RECORDING, 8 LOGGING, 16 SIM, 32 SYSTEM_IDLE, 64 TIMEOUT_WARN
- **Sensor bits**: 0 GYRO, 1 ACC, 2 BARO, 3 MAG, 4 GPS, 5 RX, 6 OSD, 7 LOG, 8 PYRO, 9 VTX, 10 CAM

  The header flag colour comes from three masks: not enabled → grey, enabled but not present → red, present but not OK → amber, OK → green.
- **Attitude**: body +Z is the rocket nose, world frame is ENU (Z up).

## Blackbox log format

See the header comment in `web/src/shared/logformat.js`. It's a magic line, a JSON header listing the fields and their types, then typed records: `0x01` sample, `0x02` event text, `0x03` phase change. Logs can be truncated at any record boundary (power loss) and still parse.

## Downlink formats

**Foxeer firmware over ELRS**: standard CRSF GPS / battery / baro altitude / flight mode, plus custom `0x80` frames (`F` fast, `S` status, `E` event) and uplink commands in a CRSF `MSP_WRITE` frame (MSP command 250). Defined in `firmware/lib/RocketCore/src/rocket_proto.h`; web decoder `web/src/shared/prs3.js`.

**CRSF telemetry (simulator)** (FC → receiver, then relayed to the radio): `web/src/shared/crsf.js`. Standard frames are GPS 0x02, Vario 0x07, Battery 0x08, Baro altitude 0x09 (Betaflight encoding), Attitude 0x1E and Flight mode 0x21 (phase name, `*` when disarmed). The FC sends one frame per telemetry slot, round robin over the enabled frames.

**LoRa packet** (FC → ground): `web/src/shared/lora.js`.
`'P' seq mask hdr [callsign] fields… crc8`. The mask byte says which field groups follow, so the ground decoder needs no configuration. Airtime uses the Semtech SX127x formula (explicit header, CRC, 8-symbol preamble, low-data-rate optimisation when a symbol is longer than 16 ms).

## Analog OSD character map

The firmware writes OSD text through this table: `web/src/shared/osdfont.js` → `SYMBOLS` and `charCode()`.

| Codes | Content |
|---|---|
| 0x00 | blank |
| 0x01–0x17 | symbols: ● ○ ◐ ° × ─ ┼ ↑ ↓ → ← ▲, battery full/half/empty, satellite, antenna, thermometer, clock, parachute, pad, bolt, camera |
| 0x20–0x7E | ASCII, including lowercase |
| 0x7F–0x9F | spare |
| 0xA0–0xFF | boot logo, 24 × 4 characters |

STATUS includes `osdFont.checksum` (FNV-1a over the 256 decoded glyphs, see `fontChecksum`). The configurator uses it to show whether the chip holds the font being edited.

## I/O config sections

`io` (`outputs[]`, `inputs[]`), `leds`, `recording.dvr` and `osd.debugInput` are described in `docs/IO.md`, with the exact fields in `web/src/shared/defaults.js`. Programs (`triggers[]`) gain `conditions.all[]` and the `wait`, `dvr`, `gpio` and `led` actions, plus the `pin_high`, `pin_low`, `dvr_start`, `dvr_stop` and `every` events.

## Config changes in this revision

- **Moved into default programs:**
  - `recording.autoStart`, `recording.stopOnDisarm`, `recording.stopAfterLanding`
  - `recording.dvr.followRecording`
  - `receiver.switches` (all except arm)
  - `beeper.onArm`, `beeper.onLaunch`, `beeper.onLowBattery`, `beeper.locatorAfterLandingS`
  - `vtx.pitOnBoot`, `vtx.pitWhenDisarmed`
  - `leds.overlays`

  See `defaultPrograms()` in `web/src/shared/defaults.js`. The firmware mirror is `prsDefaultPrograms()` in `firmware/src/config_defaults.cpp`.
- **Arm switch:** now `receiver.arm {channel, min, max}`.
- **Programs:** may carry `builtin: true` and `group`.
- **New event:** `aux_off` (switch leaves a range).
- **Recording timeout:** `recording.timeout.onTimeout` is `stop` or `notify`.
