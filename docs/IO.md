# Pins, DVR, LEDs and programs

The configurator has a full I/O editor. The Foxeer firmware implements the parts marked
below; the rest runs in the simulator and is planned.

| Feature | Firmware |
|---|---|
| Power board outputs (5 channels) | Yes |
| Recording control, DVR trigger, DJI auto-record | Yes |
| GPIO outputs and edge-captured inputs on motor pads | Yes |
| Programs (events → actions) | Yes, default set compiled in |
| Buzzer patterns | Yes |
| NeoPixels | Off by default (the bit-banged driver disturbs the link UART) |
| VTX pit mode and power (SmartAudio) | Yes |
| Servos, pyro | No |

## Motor pads as GPIO

Motor pads M1–M8 are free MCU pins on a rocket. **Pin I/O** assigns each one: GPIO output
(on/off, pulse, PWM), GPIO input (pull-up/down, invert, pulse stretch), DVR trigger,
NeoPixel data or beeper. Pads are 3.3 V and only a few mA: switch real loads through a
logic-level MOSFET. Pins used by the power board are reserved.

## DVR trigger

The pad is held low for 1 s to "press" the DVR's record input, with at least 1.2 s between
presses. Open-drain is the default and never drives the line high.

The DVR only toggles, so the FC tracks a believed state. If you wire the DVR's REC LED to an
input, the FC checks it after each press and either re-syncs or flags `STATUS MISMATCH`.
**Camera & VTX** has buttons to toggle now or correct the believed state.

## Programs

A program is: **when** *event*, **only if** *conditions*, **then** *steps*.

- **Events:** power on, arm/disarm, recording start/stop, launch, burnout, apogee, landed,
  altitude or battery thresholds, link lost/restored, switch positions, GPS fix, inputs,
  timers
- **Conditions:** phase, armed, recording, GPS fix, link, altitude, battery, inputs, rails
- **Steps:** DVR, GPIO, LEDs, rails, recording, logging, log markers and buzzer, with
  **Wait** steps between them, plus VTX pit mode and power. OSD, GPS-rate and servo steps
  exist in the simulator only

All automatic behaviour, including the defaults (record on arm, locator beeper after
landing, and so on), is an editable program. Programs can never arm the FC.

## OSD input indicator

The `DEBUGLEDINPUT` OSD element shows a GPIO input as text, for example a camera's status
LED wired to a pad. Inputs are edge-captured and the element redraws on the next video
frame, with a pulse stretch so short blips are still visible.
