# Setup

## Hardware

| Part | Notes |
|---|---|
| Foxeer H743 flight controller | 4–8S input. Other boards: see [PORTING.md](PORTING.md) |
| 2× Heltec WiFi LoRa 32 V3 | Rocket and ground radio. Use the band legal where you fly |
| GPS (u-blox M8/M10) | Optional but recommended for recovery |
| DJI O3/O4/Vista, or an analog camera + VTX | Optional, for video and OSD |
| PRS power board (rev A) | Optional, five switched outputs on the ESC connector |
| 5 V active buzzer | Recovery beeper |

## Power

- The Foxeer H743 is rated for **4–8S**. Below that its regulators are not guaranteed.
  For 2S, power the 5 V rail from a separate BEC.
- A watchdog reset keeps the flight state, a power loss does not. Use a solid
  connector and strain-relieve the battery leads.
- Check the voltage on the DJI plug before connecting an air unit.

## Wiring

| Device | FC pads | Notes |
|---|---|---|
| Rocket LoRa radio (Heltec V3) | **T7 / R7** (DJI plug), 5V, G | Heltec pin 7 → R7, pin 6 → T7 |
| GPS | **T6 / R6**, 5V, G | GPS TX → R6, GPS RX → T6 |
| DJI air unit (MSP OSD) | **T2 / R2**, power from VBAT or the DJI plug | Air unit TX → R2, RX → T2. Leave SBUS unconnected |
| Analog camera / VTX | CAM / VTX pads | Overlay from the on-board OSD chip |
| Buzzer | **BZ+ / BZ−** | 5 V active buzzer |
| Power board | 8-pin ESC connector | See [firmware/README.md](../firmware/README.md#power-board) |
| Battery | Main pads | Voltage sensing on board |

UARTs are set in `firmware/include/config.h` (`RX_UART`, `OSD_UART`). The Heltec can also
use its pins labelled TX/RX, but those share the Heltec's USB chip; pins 6/7 are cleaner.

Fit the LoRa antenna before powering the radio. Mounting orientation doesn't matter: the
board learns which way is up on the pad. Keep the rocket vertical and still for ~2 s after
power-up while it calibrates.

The IMU is ±16 g. Above that it clips, the log shows `ACCEL CLIPPED`, and the filter leans
on the barometer.

## Flashing

**Browser:** open the configurator, **Firmware flasher → Flight computer**, pick the latest
release and flash. The first time, hold BOOT while plugging in USB. After that the
configurator reboots the board into the bootloader for you.

**PlatformIO:**

```sh
cd firmware
pio run -t upload        # hold BOOT on first flash, or type "dfu" in the console
```

The STM32 ROM bootloader can't be overwritten, so you can always go back to Betaflight
with the Betaflight Configurator.

Then flash the radios: [lora/README.md](../lora/README.md).

## OSD

| Air unit | Result |
|---|---|
| DJI O3 / O4, Walksnail, HDZero | Full rocket OSD (enable custom/canvas OSD in the goggles) |
| Vista with WTFOS / msp-osd | Full rocket OSD |
| Stock Vista / DJI Air Unit | DJI's own elements: state, altitude, battery, GPS, home arrow |
| Analog | On-board overlay. Upload a font from **OSD → Analog font** if text looks wrong |

Pick analog or digital, the video system and units on the **OSD** tab, then **Save to FC**.
The Pad, Flight and Recovery layouts switch by flight phase.

The air unit sees ARMED while the FC is recording, so enable auto-record in the goggles to
record exactly the flight.

## Pre-flight

1. Power on vertical and still. 1 chirp = OK, 3 long beeps = sensor fault.
2. The **Pre-flight** tab or the ground station shows the rocket **on pad**, sensors green.
3. GPS fix.
4. Log flash well below 100 %. Download and erase old flights first.
5. Altitude reads ~0 m. If not, **Zero altitude**.
6. OSD visible and recording.
7. Battery voltage OK.
8. **Arm** (hold to arm on the ground station). Recording starts.

After landing the buzzer beeps 3× every 2 s. The ground station keeps the last GPS fix.

## After the flight

**Blackbox → Logs** lists the log on the FC. **View** plots it; download saves the raw
file, which opens in the same tab later. Export CSV, JSON or a KML track from the viewer.
Erase the log once it's saved.

## Bench test

Type `sim` in the **CLI** tab. The FC flies a simulated ~1.2 km flight through the real
flight logic, telemetry, OSD and logging, all flagged **SIM**.

## Troubleshooting

| Symptom | Check |
|---|---|
| No telemetry on the ground | Both radios on the same settings? Rocket radio OLED shows `FC OK`? |
| Rocket radio shows `NO DATA` | Heltec TX/RX to FC R7/T7 swapped? Shared ground? |
| No GPS | T6/R6 swapped? `status` in the CLI shows the baud scan |
| OSD blank on DJI | Custom OSD enabled in the goggles? T2/R2 swapped? |
| `REBOOTED IN FLIGHT` | Watchdog or brown-out: check the power wiring |
| Buzzer silent | Wired to BZ+/BZ−, not the battery pads? Active buzzer? |

## ExpressLRS instead of LoRa

Set `LINK_MODE LINK_MODE_CRSF` in `firmware/include/config.h` and wire an ELRS receiver to
T7/R7. On the radio, set **Telem Ratio 1:2** and install the bridge scripts from
[`radio/`](../radio/). The link carries about 150 B/s, so updates are slower than LoRa.
