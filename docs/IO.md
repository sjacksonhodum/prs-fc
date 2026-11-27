# Pins, DVR, NeoPixels, Programmer

## Motor pads as GPIO

On a flight controller, every motor pad (M1–M8) is an MCU pin with a timer behind it. PRS-FC doesn't drive motors, so those pads are free. In the configurator, **Pin I/O** lists every pad and spare pin, and you choose what each one does:

| Function | Needs a timer | Notes |
|---|---|---|
| GPIO output | PWM mode only | On/off, timed pulse, or PWM. Open-drain option for loads that pull up to 5 V |
| GPIO input | no | Edge-captured (EXTI). Pull up/down, invert, pulse stretch |
| Servo | yes | 50–333 Hz, see the Servos tab |
| NeoPixel data | yes | WS2812 timing |
| DVR trigger | no | RunCam-style H/L input |
| Beeper | no | Active or passive buzzer |

Motor pads are 3.3 V logic and can source or sink only a few mA. To switch real loads such as a fan, a light or a solenoid, drive a logic-level MOSFET from the pad. Pin conflicts appear in the notification bell.

## DVR trigger

Ported from `projectrocketship` (STM32, open-drain) and `projectrocketship-2` (RP2040, push-pull):

```
           idle (float)          held low = one press         idle
pin  ‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾\______________________/‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾
                             |<----- 1000 ms ----->|
                             |<-------- next press allowed after 1200 ms ------->
```

- **Wiring:** connect the pad to the DVR's remote / H-L input and share ground. Open-drain is the safe default because it never drives the line high.
- **Toggle model:** the DVR input only toggles, so the FC keeps a *believed* state. The default programs "DVR starts with recording" and "DVR stops with recording" press it at the right times. Turn them off, or write your own, in the Programmer. A press requested too early is queued, not dropped.
- **Log lead:** when logging starts on recording, the log waits **Log starts after DVR** (3 s by default, as in v2) for the DVR to spin up.
- **Status input (recommended):** wire the DVR's REC LED to a GPIO input and select it. About 1.5 s after each press the FC checks the LED. If it disagrees, the FC either trusts the LED and presses again to match the recording state (auto resync), or flags `STATUS MISMATCH`.
- **Manual controls:** Camera & VTX has buttons to toggle the DVR now, or to fix the believed state without a press.

## NeoPixels

Each LED gets a **role**:

| Role | Shows |
|---|---|
| GPS status | Green with a fix, blue pulse while searching (the v1 layout) |
| Logging / recording | Fast red pulse while recording or logging |
| Pyro & sensors | Red if fired, orange if live, teal if sensors are OK |
| Heartbeat & link | Slow green breathe |
| Flight phase | One colour per phase |
| Battery level | Red to green |
| Power rail state | On / idle / off colours |
| GPIO input mirror | Lit while the input is high |
| DVR recording | Red while the DVR records |
| Solid colour | A fixed colour you choose |

**Programmer** effects take over roles. The default LED programs blink red when armed, return to status at launch and disarm, and strobe white after landing, and the low battery program blinks amber. Effects available: solid, blink, breathe, strobe, rainbow, chase, off, or back to auto, for all LEDs or one, for N seconds or until changed.

`web/src/shared/leds.js` and `firmware/src/io/leds.cpp` are the same algorithm. The LEDs tab preview runs it on live telemetry.

## DEBUGLEDINPUT

An OSD element that shows a GPIO input as `LED HIGH` / `LED LOW`, `LED ●` / `LED ○`, or `LED 1` / `LED 0`. You set the label and pick the input. A typical use is wiring a camera, DVR or receiver status LED to a pad and watching it in the goggles.

How it stays fast:

1. **Edge interrupt:** the input is captured on each edge, never polled.
2. **Per-frame redraw:** the element is redrawn on the next video frame when its value changes. That's at most one frame of latency (20 ms PAL, 16.7 ms NTSC), the physical limit of analog video. Normal OSD elements refresh at about 12 Hz.
3. **Pulse stretch:** a blip shorter than a frame is held high for **Pulse stretch** ms (40 ms by default), so it shows for at least two frames instead of vanishing.

In the configurator, the element follows every telemetry frame in live mode, and the Pin I/O tab shows a scope trace and an edge counter for each input.

## Programmer

A program reads **When** *event* **, only if** *conditions* **, then** *steps*.

- **Events:** power on, arm/disarm, recording start/stop/timeout/warning, DVR start/stop, launch, burnout, apogee, deploys, landed, altitude above/below, battery below, rail change, link lost/restored, a switch position, GPS fix lost/acquired, log full, input high, input low, and every N seconds.
- **Conditions (all must hold):**
  - phase and armed state
  - recording, logging and DVR on/off
  - GPS fix, link up, system idle
  - altitude above/below, battery above
  - input high/low, rail state
- **Steps** run in order, and a **Wait** step pauses between them. Actions:
  - DVR start/stop/toggle
  - set a GPIO output on/off/toggle/pulse
  - an LED effect
  - set a rail or all rails
  - system idle / wake
  - start/stop recording or logging, add a log marker
  - VTX mode and power, the buzzer
  - an OSD message or profile
  - the GPS rate, or move a servo
- **Recipes** cover the common cases: DVR follows recording, LEDs breathe while recording, the landed beacon, a status LED that adds a log marker, and more.

Every automatic behaviour is a program, including the defaults the configurator ships with. You can edit or switch off any of them, and Restore defaults brings back any you deleted. Programs can never fire pyro channels or arm the FC; the arm switch has its own setting under Link › Receiver.
