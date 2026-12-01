# Ground station

The Ground station tab is a widget grid fed by up to three links at once. It works with or without the flight computer plugged in, which is the normal field setup.

```
   rocket                                    laptop (Chrome)
 ┌──────────┐   LoRa 915 MHz (km)      ┌───────────────────────────┐
 │  Foxeer  │ ───── telemetry ─────▶   │ LoRa ground radio (USB)   │──┐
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
| **LoRa** (main link) | Two Heltec V3 boards running `lora/`: one in the rocket on the FC's link UART, one on the laptop | Everything the Foxeer firmware sends over the radio: fast + status frames (altitude, speed, IMU, attitude, GPS, battery, maxima, pad distance) and event text, ~0.8 kB/s by default | Every radio command, ACKed (below) | Tens of km line of sight |
| **ELRS** (benched) | Your radio on USB: the `radio/` bridge script (two-way) or Telemetry Mirror. Needs `LINK_MODE_CRSF` in the FC firmware | The same frames at ~150 B/s, plus standard CRSF sensors | Ping, locator beeper, zero altitude, logging on/off (ACKed) | ELRS range |

**Which value is shown.** Each value remembers which link it came from and how old it is ("LoRa · 1.2 s ago"). When two links carry the same value, the better one wins (USB, then LoRa, then ELRS) as long as it's fresh. A lower link takes over after 1.5 s of silence. Stale values turn grey.

## Rocket control widget

This is the one place to make the rocket do things. It works over USB or LoRa.
- **Status:** SAFE or ARMED, the flight phase, and REC with a timer.
- **Hold to arm:** hold the button for 1 second. Arming means launch ready, and recording starts. It turns into **Disarm** once armed. Arming only works on the pad; the hint under the button says why when it can't.
- **Start / Stop recording:** a single toggle. The hint says what will record: the power-board channels marked "on while recording", plus the DJI air unit.
- **Power outputs:** a switch per power-board channel, showing its name and whether it comes on at power-up or with recording.
- **Feedback:** under every control you see *Sending…*, then **✓ Confirmed by the rocket**, or **✗ Refused: reason**. Over LoRa the ground radio keeps retrying for a few seconds.

The output names are learned from the FC over USB and remembered, so a LoRa-only session shows them too. The Commands widget holds the rest: ping, locator beeper, zero altitude and logging.

## Radio commands (LoRa)

The **Commands** widget sends these over the LoRa ground radio:
- ping
- locator beeper on or off
- start or stop recording
- zero altitude
- logging on or off
- **Arm** and **Disarm** in the widget header. On the Foxeer firmware, arming means launch ready: recording starts. Arming is accepted on the pad only, and disarming on the ground only.

The ground radio repeats a command in each of the rocket's listen windows until the FC's **ACK** or **REFUSED** event comes back. The entry in the log then changes, usually within a second. The FC ACKs a repeat without running the command twice.

**Safety:**
- **Pyro:** this firmware has none, and no command on any link can fire one.
- **Danger-key commands:** erase, reboot and simulated flight need the key. They're only repeated within the first 0.8 s, so a reboot can't run twice.
- **Network id:** set in the radio settings, so another rocket on the same frequency ignores you. It isn't security.
- **If pyro is ever added**, arming over the radio must be reconsidered first.

The old `'K'` packet format (`web/src/shared/lora.js`, used by the simulator and the `ground/` receiver) still exists. It can never arm.

## Setting up each link

**LoRa radios** (see `lora/README.md`)
1. Firmware flasher › **Rocket radio**, then **Ground radio**: flash each Heltec.
2. In the **LoRa radio settings** panel, apply the same settings to both.
3. Wire the rocket radio to the FC's link UART: Heltec 7 → R7, 6 → T7, 5V, GND. Fit the antenna before powering up.
4. Plug the ground radio into the laptop. In the Links widget, LoRa radio › Connect, then pick its port.
5. Link › Telemetry (FC on USB) shows what the FC sends and whether the rocket radio is heard.

**ELRS through the radio (EdgeTX)**, benched. Set `LINK_MODE LINK_MODE_CRSF` in `firmware/include/config.h` to use it instead of LoRa.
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
