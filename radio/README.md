# EdgeTX radio scripts (TX16S + ExpressLRS)

Carried over from ProjectRocketship-3. They turn a normal EdgeTX radio into a two-way bridge between the rocket's ELRS receiver and the computer, over the radio's USB port.

```
Foxeer H743 ──CRSF── ELRS RX ~~~ 2.4 GHz ~~~ ELRS TX module ── TX16S ──USB── web configurator (Ground station › Links › ELRS)
                                                               rktlnk.lua        or firmware/tools/ground/*.py
```

| File | What |
|---|---|
| `SCRIPTS/FUNCTIONS/rktlnk.lua` | The bridge, run as a **Special Function** so it keeps running whatever screen is showing |
| `SCRIPTS/RKT/bridge.lua` | Bridge core. Rocket → PC: every CRSF frame EdgeTX receives is written to USB, re-framed with the `0xC8` sync byte. PC → rocket: CRSF `MSP_WRITE` command frames read from USB are pushed to the ELRS module (at most 5/s, exact repeats dropped) |
| `WIDGETS/Rocket/main.lua` | Optional full-screen widget: state, altitude, GPS, battery, link (display only) |
| `SCRIPTS/TELEMETRY/rocket.lua` | The same for black-and-white radios |
| `test/` | `python3 radio/test/test_bridge.py` runs the scripts in a Lua harness against the real firmware encoder |

## Install

1. Radio USB → *USB Storage*. Copy `SCRIPTS/` and `WIDGETS/` onto the SD card, keeping the folder structure.
2. On the rocket's model: **MDL → Special Functions → SF1**: trigger **ON**, function **Lua Script**, value **rktlnk**, enabled.
3. **SYS → Hardware → USB-VCP = LUA**. Plug in USB and choose **USB Serial (VCP)**.
4. ExpressLRS Lua script: **Telem Ratio 1:2** (save, reopen, check it stuck). The default "Std" carries only about 20 B/s of rocket data. Close the ELRS script before flying: it reads from the same queue.
5. Web configurator → Ground station → Links → **ELRS › Connect**, then pick the radio's port.

The Commands widget then sends **Ping**, **Locator beeper on/off**, **Zero altitude** and **Force logging on/off** over ELRS, and shows ACK or the refusal reason when the rocket answers (about 2 s). Arming stays USB-only in the web UI.

Don't use ELRS Airport with a Ranger module inside the TX16S. On the bench, plugging in USB while in Airport mode froze the radio.
