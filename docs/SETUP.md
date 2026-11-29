# Setup guide: Foxeer H743

Carried over from ProjectRocketship-3 and updated for this repo: the firmware is in `firmware/`, the EdgeTX scripts in `radio/`, and the ground station is the web configurator's **Ground station** tab (`web/`). The Python tools are in `firmware/tools/ground/`.

## 0. Power: read this first

* The **Foxeer H743 is rated for 4–8S input** (~13–36 V). Its regulators are
  not guaranteed below that. Use a **4S** pack, or bench-test your exact pack
  voltage. If you want 2S, power the FC's 5 V rail from a separate BEC and
  check the 3.3 V rail.
* A watchdog reset recovers the flight state. A **power interruption does not**
  (backup registers are lost). Use a solid connector, strain-relieve the battery
  leads, and consider a small capacitor across the input.
* **DJI port voltage:** check what voltage your FC's DJI plug supplies and
  confirm it's within the air unit's rated input **before** connecting. Power
  the air unit from VBAT if needed.

## 1. Wiring (Foxeer H743 pads)

```
        ELRS receiver                         Foxeer H743
   ┌──────────────────┐                ┌─────────────────────────────┐
   │ 5V  ─────────────┼────────────────┼─ 5V                         │
   │ GND ─────────────┼────────────────┼─ G                          │
   │ TX  ─────────────┼───────────────►┼─ R7  (DJI plug, UART7 RX)   │   TX goes to R,
   │ RX  ◄────────────┼────────────────┼─ T7  (DJI plug, UART7 TX)   │   RX goes to T
   └──────────────────┘                │                             │
                                       │                             │
   DJI O4 / O3 / Vista air unit        │                             │
   ┌──────────────────┐                │                             │
   │ VIN ─────────────┼────────────────┼─ VBAT (check the range!)    │
   │ GND ─────────────┼────────────────┼─ G                          │
   │ TX (FC_RX) ──────┼───────────────►┼─ R2  (USART2 RX)            │
   │ RX (FC_TX) ◄─────┼────────────────┼─ T2  (USART2 TX)            │
   │ SBUS / DJI RX ───┼──── not used ──┼─                            │
   └──────────────────┘                │                             │
                                       │                             │
   GPS (u-blox M8/M10)                 │                             │
   ┌──────────────────┐                │                             │
   │ 5V / GND ────────┼────────────────┼─ 5V / G                     │
   │ TX ──────────────┼───────────────►┼─ R6                         │
   │ RX ◄─────────────┼────────────────┼─ T6                         │
   └──────────────────┘                └─────────────────────────────┘
```

These are the firmware defaults (`RX_UART 7`, `OSD_UART 2` in `firmware/include/config.h`).

* **Receiver:** 4 wires. The receiver's **TX goes to R7** and its **RX goes to T7**
  (crossed over; the DJI plug's data pins). Power it from a 5 V pad, never VBAT.
  T1/R1 also works (`RX_UART 1`) but was unreliable on this board.
* **Caddx Vista:** the FC's DJI plug is designed for it. Use the 6-pin
  cable that came with the Vista and plug it straight in.
* **DJI O4:** if its FC cable has the same 6-pin plug, plug it in. Otherwise wire
  it as shown: air-unit TX → **R7**, air-unit RX → **T7**, GND, and power.
  **Before powering it, measure the voltage on the plug's VCC pin and confirm
  it is inside the O4's rated input range** (check DJI's spec sheet). The
  SBUS/DJI-RX wire is only for DJI's own controllers; leave it disconnected.
* **ELRS on the receiver** must be the same major version as your TX
  (your Ranger runs **3.6.3**, so flash the RX with 3.6.x) and use the same bind phrase.

| Device | FC pads | Notes |
|---|---|---|
| ELRS receiver | **T7 / R7** (DJI plug pins; `RX_UART` in config.h), 5V, GND | RX "TX" → FC **R7**, RX "RX" → FC **T7** |
| GPS (u-blox M8/M10 recommended) | **T6 / R6**, 5V, GND | GPS "TX" → **R6**, GPS "RX" → **T6** |
| DJI O4 / O3 / Vista | **T2 / R2** for MSP (`OSD_UART` in config.h); power from the DJI plug or VBAT | air unit TX → **R2**, air unit RX → **T2** |
| Buzzer | BZ+ / BZ− | 5 V active buzzer |
| Battery | main pads | voltage + current sensing are on board |

Mounting doesn't matter: the firmware learns which way is up on the pad.
Just keep the rocket **vertical and still for ~2 s after power-up**
(fast LED blink = calibrating).

Accelerometer range is ±16 g. A motor that pulls more than that clips; it
shows `ACCEL CLIPPED` and the filter leans on the baro instead.

## 2. Flashing the firmware

```bash
cd firmware
pio run                 # build
# hold BOOT on the FC while plugging USB in (DFU mode), then:
pio run -t upload
```
Once this firmware is on the board you can type `dfu` in the USB console
instead of pressing BOOT. The STM32 ROM bootloader can't be overwritten, so you
can always go back to Betaflight with the Betaflight Configurator.


### Backup / going back to Betaflight
The original Betaflight 4.5.3 firmware (with your settings) was read off the board
on 2026-11-15 into `firmware/backups/foxeer_h743_original_flash.bin` (local only, not in git). To restore it exactly,
put the FC in DFU mode and run (from `firmware/`):
```bash
~/.platformio/packages/tool-dfuutil/bin/dfu-util -a 0 -s 0x08000000:leave -D backups/foxeer_h743_original_flash.bin
```

Or flash from the browser: `cd web && npm run firmware:release`, then **Firmware flasher** › Release.

Open the console with `pio device monitor` and type `help`. Then `status` should
show IMU, baro, GPS and flash all OK.

## 3. ExpressLRS + the TX16S bridge (recommended, two-way)

The radio stays a completely normal radio. A Lua script on the TX16S passes
the rocket's telemetry to the computer over USB, and the computer's commands
(erase log, arm, find-me, ...) up to the rocket.

```
rocket FC ──CRSF── EP1/EP2 RX ~~~ ELRS 2.4 GHz ~~~ Ranger ── TX16S ──USB── web configurator
                                                            rktlnk.lua         (Ground station)
```

1. **Receiver and Ranger in normal mode** (Airport OFF). Receiver protocol: CRSF.
   Firmware `config.h`: `#define LINK_MODE LINK_MODE_CRSF`.
2. **Telemetry ratio**: ExpressLRS Lua → *Telem Ratio* = **1:2**, then press RTN to save, and reopen
   to confirm it stuck. With the default "Std", the link carries only ~20 B/s of rocket data.
   Measured at 250 Hz 1:2: ~150 B/s, so `TELEMETRY_BYTES_PER_SEC` is 140. ELRS briefly boosts
   telemetry while its Lua script is open, so always test with the script **closed**.
3. **Install the bridge**: TX16S USB → *USB Storage*, copy the contents of `radio/` onto the
   SD card (same folder structure): `/SCRIPTS/FUNCTIONS/rktlnk.lua`, `/SCRIPTS/RKT/bridge.lua`,
   `/WIDGETS/Rocket/main.lua`.
   On the radio, with the ROCKET model selected:
   * **MDL → Special Functions → SF1**: Trigger **ON**, Function **Lua Script**, Value **rktlnk**,
     Enable **on**. This is the PC bridge; it runs whatever screen is showing, even with the
     backlight off.
   * *Model → Telemetry* → **Discover new sensors** (rocket powered).
   * Optional: the **Rocket** widget on a full-screen layout: state, altitude, GPS, battery and
     link quality (**DOWN LQ** = TQly). It is display-only.

   Why not a widget as the bridge: EdgeTX 2.10 only runs a widget while its screen is being
   drawn, so the link stopped whenever the screen changed or the backlight went off.
4. **USB mode**: *SYS → Hardware → USB-VCP* = **LUA**. Plug USB into the TX16S → *USB Serial (VCP)*.
5. Web configurator → **Ground station** → Links → **ELRS › Connect**, pick the TX16S port.
   The Commands widget sends ping, locator beeper, zero altitude and logging over ELRS and shows the ACK.
   (Arming stays USB-only in the web UI.)

The radio's telemetry page (*Telem* from the main screen) also shows the rocket's
state, altitude, battery and coordinates, so you can recover it without the laptop.
Also *Telemetry → Discover new sensors*: GPS/Alt/VSpd/FM appear as normal sensors.

**Do not use Airport with the Ranger in the TX16S.** On the bench, connecting
USB to a Ranger in Airport mode froze the radio, which rebooted when the cable
was pulled.

### Changing ELRS settings from the computer (WiFi dongle)
`firmware/tools/elrs_wifi.sh` connects a USB WiFi dongle to the device's hotspot
with *never-default-route*, so ethernet keeps the internet:
* Ranger hotspot: ExpressLRS Lua → *WiFi Connectivity → Enable WiFi*.
* Receiver hotspot: switch the radio off and wait ~60 s.
Settings saved in the web UI only apply after **Save, then Reboot**.

## 4. DJI O4 / O3 / Caddx Vista OSD

### Which port
The Vista's 6-pin cable fits the FC's **DJI plug** (power + data on UART7).
If the receiver uses UART7, the two can't share it. Either:
* **Swap (recommended):** receiver → **T2/R2** (`RX_UART 2`), Vista → **DJI plug** (`OSD_UART 7`). Plug and play.
* or keep the receiver on UART7 and wire the Vista's data to **T2/R2** (Vista TX → R2, Vista RX → T2),
  power from VBAT (Vista: 7.4–17.6 V, so 4S is fine). Leave the SBUS wire unconnected.

### What it shows
| Air unit firmware | What you get |
|---|---|
| **Stock Vista / DJI Air Unit** (V1/V2 goggles) | DJI's own elements, placed by the FC: link, **flight state + altitude** (craft name, cycles to MAX altitude and warnings every 2 s), battery + cell voltage, satellites, arrow + distance to the pad, altitude, vertical speed, ground speed, **latitude / longitude**. In the goggles: *Settings → Display → Custom OSD = ON*. |
| **Vista + WTFOS / msp-osd** | the full rocket OSD. Set `OSD_COLS 60`, `OSD_ROWS 22` in config.h. |
| **DJI O3 / O4** | the full rocket OSD (53×20, the default). Enable canvas / custom OSD in the goggles. |

Stock layout (30×16 grid, DJI draws its own icons/units; `.` = video):
```
..............................
.99.....DESCENT 812M...15.9V..
.S14..........^........3.97V..
..............................
.A812.................H432....
.V-21.4...............0KM/H...
..............................
.37.5551234.....-122.1234567..
```
The air unit sees **ARMED** while the FC is recording, and always in flight. Recording
starts when you arm (web Arm button, `arm` in the console, or an arm switch: `RC_ARM_CHANNEL`)
and stops on disarm and 30 s after landing. Turn on auto-record in the goggles and the O4
records exactly that. The board no longer arms itself at power-up (`AUTO_ARM` in config.h).

## 5. Pre-flight checklist

1. Power on with the rocket **vertical and still**: 2 chirps = calibrated, 3 long beeps = sensor fault.
2. Ground station: state **On pad**; over USB the header flags GYRO, ACC, BARO, GPS, RX and LOG are green.
3. GPS fix (on the pad: 2 chirps every 5 s = armed + fix, 1 chirp = no fix).
4. `LOG FLASH` well below 100 %. Download and erase old flights first.
5. Altitude reads ~0 m. If not, send **Zero altitude** (Ground station › Commands, or `zero` in the console).
6. OSD visible in the goggles, recording.
7. Battery voltage OK.

After landing the buzzer beeps 3× every 2 s. Coordinates stay on the ground
station (last known fix), the handset GPS sensor, and the OSD bottom line.

## 6. After the flight

```bash
python3 firmware/tools/ground/download_log.py --plot    # FC on USB, CSVs + plots
python3 firmware/tools/ground/download_log.py --erase   # erase only after a good download
```
Or in the web configurator: **Blackbox › Logs** on the FC lists the flash log; View plots it, the download button saves the raw `.bin` (it opens in the Logs tab later).

## 7. Bench test without launching

USB console → `sim` (or type `sim` in the configurator's CLI tab). The rocket recalibrates,
then flies a simulated ~1.2 km flight through the real flight logic,
telemetry, OSD and logging. Everything is flagged **SIM**. Afterwards it
recalibrates on the real sensors.

## Troubleshooting

| Symptom | Check |
|---|---|
| `NO TELEMETRY` on ground | Telem ratio 1:2? Handset VCP mode = Telem Mirror? Correct port? |
| Only ~1 fast packet/s | Raise the telemetry ratio or packet rate, or lower `TELEMETRY_BYTES_PER_SEC` |
| `NO GPS` | T6/R6 swapped? `status` shows `SCAN <baud>` while searching |
| Command "no ACK after 3 tries" | Commands only work over Airport (or USB console) |
| OSD blank on O4 | Canvas mode enabled in the goggles? `status` → `OSD air unit linked=1`? T7/R7 swapped? |
| `REBOOTED IN FLIGHT` | Watchdog or brown-out. Check the power wiring |
