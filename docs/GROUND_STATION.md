# Ground station

The **Ground station** tab is a grid of widgets fed by up to three links at once. It works
without the flight computer plugged in, which is the normal field setup.

## Links

| Link | Hardware | Range |
|---|---|---|
| **USB** | Cable to the FC. Full telemetry and every command | Bench, pad |
| **LoRa** | The PRS ground radio (Heltec V3) on this computer's USB | Tens of km line of sight |
| **MAVLink** | ExpressLRS TX module in MAVLink mode, a SiK / RFD900 radio, or a serial adapter | Depends on the radio |

Each value shows which link it came from and how old it is. When several links carry the
same value the best fresh one wins (USB, then LoRa, then MAVLink). Stale values turn grey.

To connect: **Links** widget → **Connect** on the radio's row and pick its port. For MAVLink,
choose the baud first (460800 for ELRS, 57600 for most SiK radios). Every link also has a
**Simulate** button that runs the simulator's telemetry through the real decoder.

A MAVLink radio can also feed QGroundControl or Mission Planner instead; see
[MAVLINK.md](MAVLINK.md).

## Rocket control

The Rocket control widget works over USB, LoRa or MAVLink:

- **Hold to arm** (1 s). Arming means launch ready and starts recording. Pad only.
- **Start / stop recording**
- **Power outputs:** one switch per power-board channel
- Each control shows *Sending…*, then **Confirmed** or **Refused: reason**

The **Commands** widget has ping, locator beeper, zero altitude and logging on/off.

Commands are repeated until the rocket confirms them, and the FC never runs a repeat twice.
Erase, reboot and simulated flight need a danger key. The LoRa network id keeps other
rockets on the same frequency out; it isn't security.

## Range test

The **Range test** widget (or the Range test layout preset) logs RSSI, SNR, packet rate and
loss against the distance between the rocket and the pad, or this computer's location, once
a second. It plots the signal, shows the farthest point the rocket was still heard, and for
LoRa projects the maximum range from the radio's sensitivity with a 10 dB margin. Export the
samples as CSV.

## Video

The Video widget shows any USB capture device the browser can see: an analog receiver
through a USB grabber, or goggles with HDMI out through a capture card. It can overlay
altitude, speed, phase, battery and RSSI, record to WebM with the overlay, and go full screen.

## Layout

**Edit layout** to move (drag the header), resize (drag the corner), remove or add widgets,
or load a preset (Flight, Video, Recovery, Range test, Bench). The layout is saved in the
browser. On a phone the widgets stack in one column.
