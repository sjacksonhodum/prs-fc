# PRS-FC firmware

PlatformIO, STM32 Arduino core. Builds for the Foxeer F722 and H743 targets:

```sh
pio run -e foxeer_f722     # STM32F722 (Nucleo-F722ZE definition until the Foxeer board file lands)
pio run -e foxeer_h743     # STM32H743VIT6
```

## What's here

| Module | File | What it does |
|---|---|---|
| Pad table | `include/prs_pins.h` | Motor pads, LED and buzzer pads per target, plus `"PB0"` → pin parsing |
| GPIO outputs | `src/io/gpio_out.*` | On/off, timed pulse, PWM (`analogWrite` on the pad timer), open-drain |
| GPIO inputs | `src/io/gpio_in.*` | `CHANGE` interrupts, invert, edge counter, pulse stretch, rising/falling events |
| DVR trigger | `src/io/dvr.*` | Port of the projectrocketship v1/v2 DVR logic, plus queued presses and status-LED resync |
| NeoPixels | `src/io/leds.*` | Port of `web/src/shared/leds.js`: roles, overlays, Programmer effects, fade |
| Programmer | `src/logic/programmer.*` | Events → conditions → actions with wait steps. Fixed-size, no heap |
| Fast OSD | `src/osd/osd_fast.*` | DEBUGLEDINPUT redrawn on change every frame |
| Wiring | `src/main.cpp` | Recording drives the DVR, inputs feed events, actions dispatch to the modules |

## Not here yet

Flight logic, sensors, MSP and the MAX7456 driver. Those get ported from the existing flight controller code. `web/src/sim/fc-sim.js` is the reference for every behaviour, and `npm run conformance -- --port …` (in `web/`) checks the result.

Over USB serial at 115200 baud, sending `r` toggles recording, so you can watch the DVR line and LEDs on the bench.
