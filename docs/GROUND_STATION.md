# Ground station

The Ground station tab is a widget grid fed by up to three links at once. It works with or without the flight computer plugged in, which is the normal field setup.

```
   rocket                                    laptop (Chrome)
 ┌──────────┐   LoRa 433 MHz (km)      ┌───────────────────────────┐
 │  PRS-FC  │ ───── telemetry ─────▶   │ LoRa ground receiver (USB)│──┐
 │          │ ◀──── commands ──────    └───────────────────────────┘  │
 │          │   ELRS 2.4 GHz                                          ├─▶ Ground station
 │          │ ───── CRSF sensors ──▶  radio (EdgeTX) ── USB mirror ───┤   (merged state)
 │          │ ◀──── sticks/switches                                    │
 │  camera ─┼── VTX 5.8 GHz ──▶ video receiver ── capture card (USB) ──┘   + video widget
 └──────────┘
        └── USB (bench and pad only: full telemetry, events, arming)
```

## Links

| Link | Hardware | Carries | Uplink | Range |
|---|---|---|---|---|
| **USB** | Cable to the FC | Everything: full telemetry, events, attitude | All commands, including arming | Bench, pad |
| **LoRa** | Ground receiver (`ground/`, or your projectrocketship-2 station) | The LoRa packet: phase, flags, altitude, speed, max, GPS, battery, rails, pyro, time | Limited commands (below) | Kilometres |
| **ELRS** | Your radio on USB: the `radio/` bridge script (two-way) or Telemetry Mirror | Foxeer firmware: fast + status frames (altitude, speed, IMU, attitude, GPS, battery, link, maxima) and event text. Standard CRSF sensors too | Bridge: ping, locator beeper, zero altitude, logging on/off (ACKed). Sticks and switches | ELRS range |

**Which value is shown.** Each value remembers which link it came from and how old it is ("LoRa · 1.2 s ago"). When two links carry the same value, the better one wins (USB, then LoRa, then ELRS) as long as it's fresh. A lower link takes over after 1.5 s of silence. Stale values turn grey.

## LoRa uplink commands

These can be sent from the **Commands** widget:
- start or stop recording
- locator beeper on or off
- VTX pit or run
- system idle or wake
- OSD profile
- LEDs strobe
- ping

**Safety:**
- **Arming:** only over USB from the web UI, never over a radio. (The Foxeer firmware also accepts arm over ELRS from `firmware/tools/ground/`; it has no pyro.)
- **Pyro:** no command can fire a pyro channel. The packet format has no such command, and the FC decoder (`firmware/src/radio/lora_cmd.cpp`) rejects anything outside the list.
- **Command key:** a per-craft byte (Link › Telemetry › LoRa) so another rocket on the same frequency ignores you. It isn't security.
- **Duplicates:** repeated packets with the same sequence number are ignored.
- **Confirmation:** the LoRa packet has no explicit acknowledgement. You see the result in the next telemetry packet (for example, the REC flag).

Packet format: `'K' seq cmd arg key crc8`, defined in `web/src/shared/lora.js`.

## Setting up each link

**LoRa ground receiver**
1. Set up the receiver hardware as described in `ground/README.md`.
2. Match the radio settings to Link › Telemetry › LoRa.
3. In the Links widget, LoRa receiver › Connect, then pick the board's data port.

**ELRS through the radio (EdgeTX)**
1. Recommended: install the bridge from `radio/` (see `radio/README.md`): Special Function **Lua Script › rktlnk**, **USB-VCP = LUA**. It carries everything the Foxeer firmware sends, and commands back up.
   Receive-only alternative: USB-VCP = **Telemetry Mirror** (standard CRSF sensors only, no commands).
2. ExpressLRS **Telem Ratio 1:2**, or the link carries only about 20 B/s.
3. Plug the radio into the laptop and choose **USB Serial (VCP)** when it asks.
4. In the Links widget, ELRS › Connect.

When ELRS is the only uplink, the Commands widget sends over it and greys out commands the firmware doesn't have over the radio. Each entry turns to **ACK** (or shows the refusal reason) when the rocket's event comes back, usually within 2 s. The bridge drops exact repeats and sends at most 5 commands per second.

**Simulator.** Every link has a Simulate button. It reads the bytes the simulated FC actually transmitted, so ranges, rates and stale values behave like the real thing.

## Video

The Video widget shows any USB capture device the browser can see (UVC):
- **Analog:** a 5.8 GHz receiver's AV out into a USB video grabber.
- **Digital:** the goggles' HDMI out, if they have one, into an HDMI capture card.
- **DJI Integra:** it has no HDMI out, and its USB video needs DJI's own software, so it won't appear as a capture device.

Options:
- **Overlay:** draws altitude, speed, phase, battery and LoRa RSSI over the picture.
- **Record:** saves the video with the overlay burned in, as a WebM file.
- **Full screen:** for a TV at the launch site.

## Layout

Click **Edit layout**, then:
- **Move:** drag a widget's header.
- **Resize:** drag the corner.
- **Remove:** the × on the widget.
- **Add widget:** pick from the list.
- **Presets:** Flight, Video, Recovery or Bench.

The layout is saved in the browser. On a phone, widgets stack in one column.

**Widgets:**
- **Flight data:** flight numbers, phase, altitude, vertical speed, acceleration.
- **Position and attitude:** map, GPS & recovery (coordinates, distance and bearing from the pad, open in maps), attitude.
- **Links and control:** links, commands.
- **System:** power, recovery & recording, event log.
- **Video and simulator:** video, simulator controls.
