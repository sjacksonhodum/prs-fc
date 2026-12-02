# Ground station

The **Ground station** tab is a grid of widgets fed by up to three links at once. It works
without the flight computer plugged in, which is the normal field setup.

## Links

| Link | Hardware | Range |
|---|---|---|
| **USB** | Cable to the FC. Full telemetry and every command, including arming | Bench, pad |
| **LoRa** (main) | Ground Heltec V3 on the laptop's USB, rocket Heltec on the FC | Tens of km line of sight |
| **ELRS** | EdgeTX radio on USB with the `radio/` bridge, FC built with `LINK_MODE_CRSF` | ELRS range, ~150 B/s |

Each value shows which link it came from and how old it is. When several links carry the
same value the best fresh one wins (USB, then LoRa, then ELRS). Stale values turn grey.

To connect: **Links** widget → **LoRa radio › Connect** and pick the ground radio's port.
Every link also has a **Simulate** button that reads what the simulator actually transmitted.

## Rocket control

The Rocket control widget works over USB or LoRa:

- **Hold to arm** (1 s). Arming means launch ready and starts recording. Pad only.
- **Start / stop recording**
- **Power outputs:** one switch per power-board channel
- Each control shows *Sending…*, then **Confirmed** or **Refused: reason**

The **Commands** widget has ping, locator beeper, zero altitude and logging on/off.

Over LoRa the ground radio repeats a command until the rocket ACKs it, and the FC never runs
a repeat twice. Erase, reboot and simulated flight need a danger key and are only repeated
for 0.8 s. The network id keeps other rockets on the same frequency out; it isn't security.

## Video

The Video widget shows any USB capture device the browser can see: an analog receiver
through a USB grabber, or goggles with HDMI out through a capture card. It can overlay
altitude, speed, phase, battery and RSSI, record to WebM with the overlay, and go full screen.

## Layout

**Edit layout** to move (drag the header), resize (drag the corner), remove or add widgets,
or load a preset (Flight, Video, Recovery, Bench). The layout is saved in the browser.
On a phone the widgets stack in one column.
