# PRS LoRa radios (Heltec WiFi LoRa 32 V3)

The main link between the rocket and the ground. It uses two Heltec V3 boards, each an ESP32-S3 with an SX1262 radio and a 0.96" OLED:

```
 Foxeer H743 ──UART 230400── rocket radio ))) LoRa 915 MHz ((( ground radio ──USB── configurator
   (FC)        CRSF frames    (heltec_rocket)                    (heltec_ground)      Ground station
```

- **Down:** every telemetry frame the FC sends.
  - fast: altitude, speed, IMU, attitude, battery
  - status: GPS, maxima, health, pad distance
  - events: launch, apogee, ACKs
  - These are the same frames ELRS carried, but at about 0.8 kB/s on the default settings instead of 150 B/s.
- **Up:** every radio command the FC has, each confirmed by an ACK: ping, locator beeper, start or stop recording, arm or disarm (launch ready, pad only), zero altitude, logging on or off.
- **No flight logic runs on the radios.** If a Heltec resets, the FC carries on and the flash log is unaffected.

## Flashing

Use the configurator's **Tools › Firmware flasher**.

**Rocket radio, already wired into the rocket:** pick **Rocket radio**, set **Connection: Through the flight computer**, and plug in only the FC's USB. This works like flashing an ELRS receiver through Betaflight passthrough:
- The firmware update (about 40 s) and the **LoRa radio settings** go over the FC's link UART, so you never need to reach the Heltec's USB-C.
- Telemetry to the radio pauses while you're connected and resumes 4 s after you close the connection.
- The FC refuses passthrough in flight.

**First flash, the ground radio, or a radio that no longer boots:** pick the radio, use **Heltec USB-C**, choose the release (or drop in `firmware-merged.bin`) and flash. Then apply the same **LoRa radio settings** to both radios.

To flash by hand: `pio run -e heltec_rocket -t upload` and `pio run -e heltec_ground -t upload`. To publish the images to the web flasher: `cd ../web && npm run firmware:release`.

If the board isn't found over USB-C:
- Use a USB-C data cable; some are charge-only.
- Hold PRG, tap RST, release PRG, then flash.

**How the passthrough works:**
- The configurator sends MSP `RADIO_PT` (0x5070) to the FC, and the FC relays the bytes to the Heltec. While the session lasts, the FC pauses telemetry.
- The Heltec accepts text lines starting with `@PRS ` on that UART (`src/common/console.h`). Firmware updates go in 696-byte chunks, each with a CRC-32 and an acknowledgement. A garbled chunk is sent again.
- At the end, the ESP32 checks the whole image before switching to it, so a broken transfer leaves the old firmware running.

## Wiring (rocket radio)

| Heltec V3 | Foxeer H743 |
|---|---|
| pin 7 (TX), recommended, or the pin labelled **TX** | R7 (the link UART, `RX_UART` in `firmware/include/config.h`) |
| pin 6 (RX), recommended, or the pin labelled **RX** | T7 |
| 5V | 5V pad |
| GND | GND |

- **Either pair of pins works.** The rocket radio listens to both at 230400 baud and shows which one it uses: `FC OK … 6/7` or `… TXRX`.
- **Pins 6/7 keep the Heltec's USB-C free and the signal clean.** The labelled TX/RX pins are shared with the USB chip: while the FC is wired there, flashing over the Heltec's USB-C fails, and long lines (firmware updates through the FC) can arrive corrupted. Short telemetry frames usually get through, so the link can look fine.
- **The Heltec's USB console runs at 230400 baud.** The ground radio's runs at 460800.
- **Antenna:** fit it before powering up. Transmitting without one can damage the SX1262. Keep it outside carbon fibre, and away from the GPS and the DJI antennas.
- **FC firmware:** must be built with `LINK_MODE LINK_MODE_LORA`, which is the default.

## Settings

Both radios must use the same values. They're saved on each board.

| Preset | SF / BW | Data | Flight updates | Range (rough, line of sight) |
|---|---|---|---|---|
| Fast | SF7 / 500 kHz | ~1.4 kB/s | ~22 Hz | ~28 km |
| **Balanced** (default) | SF8 / 500 kHz | ~0.8 kB/s | ~13 Hz | ~37 km |
| Long range | SF9 / 250 kHz | ~240 B/s | ~4 Hz | ~70 km |
| Max range | SF10 / 250 kHz | ~140 B/s | ~2 Hz | ~90 km |

- **Range** assumes the stock antennas, 22 dBm and a 20 dB margin. On the ground after landing, expect a small fraction of it.
- **Frequency:** 915 MHz by default. Use your board's band and your local rules: 902–928 MHz in the US, 863–870 MHz in the EU, where most sub-bands allow a 1 % duty cycle.
- **Network id:** radios with a different id ignore each other. It isn't security.

Over USB serial (ground radio 460800 baud, rocket radio 230400):

```
CFG?                                          current settings
CFG f=915.000 sf=8 bw=500 cr=5 p=22 net=1     change and save (any subset)
CFG defaults
STAT?                                         rocket radio counters
ID?                                           role and firmware version
OTA / OTAW / OTAEND                           firmware update (the flasher does this)
```

## How the link works

Every LoRa packet is `[net][flags][seq][CRSF frames…]`, with the LoRa CRC on (`src/common/radio.h`).

- **Rocket radio:**
  - Queues the FC's frames and sends them in packets of up to 180 bytes, as fast as the air time allows.
  - After every second packet (every packet for 3 s after the ground spoke), it listens for a short window.
  - Four times a second it sends the FC a `RadioStatus` frame (`proto::SUB_RADIO`). This tells the FC how many bytes/s to send, how well the ground is heard and the uplink LQ.
  - The FC paces its telemetry to that figure, so nothing piles up.
- **Ground radio:**
  - Prints each packet as `PRS <rssi> <snr> <hex>`, plus a `STAT …` line every second.
  - Answers the rocket's listen windows. A queued command goes first; otherwise it sends a heartbeat once a second, so the rocket knows it's heard.
  - Repeats a command until the FC's ACK or REFUSED event comes back. Commands that need the danger key are only repeated within the first 0.8 s. The FC ACKs a repeat of the same command without running it twice.

## OLED

**Rocket radio** (pad and bench check; PRG turns the screen off):

```
ROCKET RADIO        net 1
915.0 SF8 BW500 22dBm
FC  OK  1180 B/s           <- "NO DATA (wires?)" if the FC is silent
TX  8 pk/s  q94B
GND -71dBm LQ100%          <- the ground radio as heard in the rocket
PAD ARM 0m           9sat
```

**Ground radio.** PRG cycles through four pages. It jumps to RECOVERY when the rocket reports landing.

```
FLIGHT                      RECOVERY                    LINK                        EVENTS
COAST ARM     -84 ▂▄▆█      RECOVERY      LOST 12s      LINK          -90 ▂▄▆_      EVENTS
 1534       m   +21.4       fix 3s ago  11 sats         915.0 SF8 BW500 n1          2s  APOGEE 1534M T+1
                  m/s       37.555123                   RX 8/s  loss 2%             14s LAUNCH! 9.8G
MAX 1534m       T+14.2      -122.123456                 -90dBm SNR 6.5 0s           1m  ARMED
GPS 11  16.40V     LOG      432m from pad @ 215         UP -79dBm LQ100%     PC     2m  CMD 10 OK (RADIO
```

- **FLIGHT:**
  - state, armed and sim flags
  - altitude (large)
  - vertical speed
  - maximum altitude and T+
  - satellites, battery and whether the FC is logging
- **RECOVERY:** the last good GPS fix, kept after the signal is lost, with its age, satellite count, and distance and bearing from the pad.
- **LINK:** radio settings, packet rate and loss over the last 16 s, RSSI and SNR, how well the rocket hears the ground (UP), and whether a PC is attached.
- **EVENTS:** the last four FC events, newest first.

The top-right corner of every page shows the signal: RSSI and SNR bars, `LOST 12s` once the rocket goes quiet, or `NO SIGNAL` before the first packet.
