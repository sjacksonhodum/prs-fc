# Setup

From parts on the bench to a rocket ready to fly.

## Hardware

| Part | Notes |
|---|---|
| Foxeer H743 flight controller | 4–8S input. Other boards: see [PORTING.md](PORTING.md) |
| Radio link, one of: | |
| · 2× Heltec WiFi LoRa 32 V3 | The PRS LoRa link: tens of km line of sight. Use the band legal where you fly |
| · ExpressLRS receiver + TX module (ELRS 3.5+) | In MAVLink mode. Also gives you switches (arm, find-me) |
| · SiK / RFD900 radio pair | MAVLink |
| GPS (u-blox M8/M10) | Recommended for recovery |
| Video: DJI O3/O4/Vista, or an analog camera + VTX | Optional. SmartAudio VTXs are controlled by the FC |
| PRS power board (rev A) | Optional, five switched outputs on the ESC connector |
| 5 V active buzzer | Recovery beeper |

## Power

- The Foxeer H743 is rated for **4–8S**. Below that its regulators are not guaranteed.
  For 2S, power the 5 V rail from a separate BEC.
- A watchdog reset keeps the flight state, a power loss does not. Use a solid connector and
  strain-relieve the battery leads.
- Check the voltage on the DJI plug before connecting an air unit.

## Wiring

| Device | FC pads (default) | Notes |
|---|---|---|
| Radio (LoRa Heltec or MAVLink radio) | **T7 / R7** (DJI plug), 5V, G | Radio TX → R7, radio RX → T7. Heltec: pin 7 → R7, pin 6 → T7 |
| GPS | **T6 / R6**, 5V, G | GPS TX → R6, GPS RX → T6. Fixed |
| DJI air unit (MSP OSD) | **T2 / R2**, power from VBAT or the DJI plug | Air unit TX → R2, RX → T2. Leave SBUS unconnected |
| SmartAudio VTX | any free **T** pad (T1 or T3) | One wire, VTX SmartAudio pad → FC T pad |
| Analog camera / VTX video | CAM / VTX pads | Overlay from the on-board OSD chip |
| Buzzer | **BZ+ / BZ−** | 5 V active buzzer |
| Power board | 8-pin ESC connector | See [firmware/README.md](../firmware/README.md#power-board) |
| Battery | Main pads | Voltage sensing on board |

The radio, air unit and SmartAudio UARTs can be moved in the configurator: **Ports &
modules** (choose a function per UART), then Save and reboot.

Fit antennas before powering any radio. Mounting orientation doesn't matter: the board
learns which way is up on the pad. Keep the rocket vertical and still for ~2 s after power-up
while it calibrates.

The IMU is ±16 g. Above that it clips, the log shows `ACCEL CLIPPED`, and the filter leans on
the barometer.

## Flashing

Open the configurator, **Firmware flasher → Flight computer**, pick the newest release and
flash. The first time, hold BOOT while plugging in USB; after that the configurator reboots
the board into the bootloader itself. When a newer release is out, the configurator shows
**Update** in the header as soon as the board is connected.

Then flash the radios (LoRa: [lora/README.md](../lora/README.md)).

The STM32 ROM bootloader can't be overwritten, so you can always go back to Betaflight with
the Betaflight Configurator.

## Settings

Everything below is set in the configurator and saved on the FC. Locked (greyed-out) fields
aren't adjustable in this firmware yet.

- **Radio link:** LoRa or MAVLink, switch channels, telemetry rate
- **Ports & modules:** which UART does what
- **Flight & recovery:** launch, burnout, apogee and landing detection
- **Power:** cells, low-battery warning, voltage scale, power board channels
- **Sensors › GPS:** baud and rate
- **Blackbox › Logging setup:** log rates and pre-launch history
- **OSD:** analog or digital, layouts, DJI canvas size
- **Camera & VTX:** VTX band, channel, power and the VTX table

UART, link and OSD canvas changes apply after a reboot; the configurator offers it.

## Video and OSD

| Air unit | Result |
|---|---|
| DJI O3 / O4, Walksnail, HDZero | Full rocket OSD (enable custom/canvas OSD in the goggles) |
| Vista with WTFOS / msp-osd | Full rocket OSD, canvas 60 × 22 |
| Stock Vista / DJI Air Unit | DJI's own elements: state, altitude, battery, GPS, home arrow |
| Analog | On-board overlay. Upload a font from **OSD → Analog font** if text looks wrong |

The air unit sees ARMED while the FC is recording, so turn on auto-record in the goggles to
record exactly the flight.

**SmartAudio VTX:** set a UART to "VTX SmartAudio" on Ports, wire its T pad to the VTX's
SmartAudio pad, and pick band, channel and power on Camera & VTX. Use the VTX's own table
(Import Betaflight) if it isn't a standard 25/200/500/800 mW SmartAudio 2.0 unit. By
default the VTX sits in pit mode until you arm and goes back to pit mode 20 s after landing;
change that in the Programmer.

## Range test

Before the first flight, check the radio link: Ground station › Layout preset **Range test**,
connect the ground radio, press Start and carry the rocket away (antenna up, line of sight).
The widget logs signal against distance and projects the maximum range with a 10 dB margin.

## Pre-flight

1. Power on vertical and still. 1 chirp = OK, 3 long beeps = sensor fault.
2. The **Pre-flight** tab or the ground station shows the rocket **on pad**, sensors green.
3. GPS fix.
4. Log flash well below 100 %. Download and erase old flights first.
5. Altitude reads ~0 m. If not, **Zero altitude**.
6. OSD visible and recording.
7. Battery voltage OK.
8. **Arm** (hold to arm on the ground station, or the arm switch). Recording starts.

After landing the buzzer beeps 3× every 2 s and the ground station keeps the last GPS fix.

## After the flight

**Blackbox → Logs** lists the logs on the FC: a new one starts at each power-up, arm and
recording (an arm that starts recording counts once). **View** plots a log and opens the **replay**:
play the flight back with the 3D attitude, the track on the map and the events. Export CSV,
JSON or a KML track. Erasing deletes all logs at once (the flash can't erase one log on its
own), so download the ones you want first. The FC keeps the list of the last 18 logs.

## At the field without internet

Open the hosted configurator once while online (and zoom the map around your launch site).
It then works offline: Settings › Offline use shows the status and can install it as an app.

## Bench test

Type `sim` in the **CLI** tab. The FC flies a simulated ~1.2 km flight through the real
flight logic, telemetry, OSD and logging, all flagged **SIM**.

## Troubleshooting

| Symptom | Check |
|---|---|
| No telemetry on the ground | Both LoRa radios on the same settings? Rocket radio OLED shows `FC OK`? MAVLink: the link set to MAVLink and the baud matching? |
| Rocket radio shows `NO DATA` | Radio TX/RX to FC R7/T7 swapped? Shared ground? |
| No GPS | T6/R6 swapped? `status` in the CLI shows the baud scan |
| OSD blank on DJI | Custom OSD enabled in the goggles? T2/R2 swapped? |
| VTX doesn't change channel | Camera & VTX › Now says "No answer"? Check the SmartAudio wire and the UART |
| `REBOOTED IN FLIGHT` | Watchdog or brown-out: check the power wiring |
| Buzzer silent | Wired to BZ+/BZ−, not the battery pads? Active buzzer? |

Still stuck: **Settings › Report a bug** opens a GitHub issue with your versions filled in.
