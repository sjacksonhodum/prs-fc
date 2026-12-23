# Firmware: Foxeer H743 and generic boards

PlatformIO, STM32 Arduino core. Envs: `foxeer_h743`, plus `generic_f405`, `generic_f411`,
`generic_f722`, `generic_f745` and `generic_h743`, which take their pin map from a board config
saved on the FC ([docs/CUSTOM_TARGETS.md](../docs/CUSTOM_TARGETS.md)). The pins below are the
Foxeer's.

```sh
pio run                  # build
pio run -t upload        # flash over DFU (hold BOOT the first time, later type "dfu" in the console)
pio device monitor       # console at 115200, type "help"
make -C test/host        # PC tests
python3 tools/fc.py flash
```

Wiring and first flight: [docs/SETUP.md](../docs/SETUP.md).

## Layout

| Path | Contents |
|---|---|
| `include/config.h` | Defaults for every setting; most can be changed from the configurator (`src/settings.*`) |
| `include/boards/` | Per-board pin maps and pad tables, selected by `-DBOARD_<NAME>` ([porting](../docs/PORTING.md)) |
| `lib/RocketCore/` | Hardware-independent core: flight logic, Kalman filter, AHRS, LoRa frames, MAVLink, SmartAudio, log format (tested on the PC) |
| `src/main.cpp` | Main loop |
| `src/imu.* baro.* gps.* power.* beeper.*` | Drivers (MPU6000 / ICM42688P, DPS310, u-blox / NMEA) |
| `src/flashlog.* logger.*` | 16 MB flash log |
| `src/link.*`, `src/mav_link.*` | Radio link: LoRa, or MAVLink ([docs/MAVLINK.md](../docs/MAVLINK.md)) |
| `src/settings.*` | Settings changed from the configurator or MAVLink, saved in the MCU's flash |
| `src/vtx.*` | SmartAudio VTX control and the VTX table |
| `src/osd*` | DJI MSP DisplayPort and analog AT7456E OSD |
| `src/msp_host.*` | Configurator protocol on the USB port |
| `src/pdb.*` | Power board outputs |
| `src/io_core.*`, `src/io/`, `src/logic/` | GPIO, DVR trigger, LEDs, programs |
| `test/host/` | PC tests |
| `tools/` | `fc.py` (flash, commands), `gen_mavlink.py`, `ground/download_log.py` |

## Pins

The radio, air unit and SmartAudio can use T1/R1, T2/R2, T3/R3 or T7/R7 (Ports & modules in the
configurator); the table shows the defaults.

| Function | Pads | MCU |
|---|---|---|
| IMU (SPI2) | on board | PB13/14/15, CS PB12 |
| Baro DPS310 (I2C1) | on board | PB8 / PB9 |
| Flash W25Q128 (SPI3) | on board | PC10/11/12, CS PA15 |
| Analog OSD AT7456E (SPI1) | on board | PA5/6/7, CS PA4 |
| Radio link (default) | T7 / R7 | UART7 PE8 / PE7 |
| DJI MSP OSD (default) | T2 / R2 | USART2 PA2 / PA3 |
| SmartAudio (optional) | T1 or T3 | USART1 PA9 / USART3 PB10 |
| GPS | T6 / R6 | USART6 PC6 / PC7 |
| Battery voltage | main pads | PC3 |
| Buzzer / status LED | BZ / on board | PD2 / PC13 |
| Motor pads M1–M8 | M1–M8 | PB4, PB5, PB0, PB1, PD12, PD13, PC8, PC9 |
| LED strip | LED | PA8 |

## Logging

Every IMU sample in flight (1 kHz, about 4 minutes per 16 MB), 10 Hz on the pad, and 2 s of
full-rate history before launch. A system record (outputs, recording state, CPU load, MCU
and IMU temperature, radio SNR) is written at 10 Hz in flight, 2 Hz on the pad, and on every
change. Download and erase between flights from **Blackbox → Logs**.

## Power board

With `PDB_ENABLED` (default), the 8-pin ESC connector drives the PRS power board:

| ESC pin | FC pad | MCU | Channel | Board output |
|---|---|---|---|---|
| 6 | M4 | PB1 | CH1 | J10 |
| 7 | Curr | PC2 | CH2 | J20 |
| 8 | R8 | PE0 | CH3 | J30 |
| 3 | M1 | PB4 | CH4 | J40 |
| 4 | M2 | PB5 | CH5 | J50 |
| 5 | M3 | PB0 | CH6 (pyro) | J60, held low, never driven |

Out of the box every channel is unnamed (shown as CH1–CH5), off at power-up and not
following recording. The configurator asks for names the first time it connects and the
outputs are still unnamed.

All six pins are driven low at boot. Current sensing is off because CH2 uses the Curr pin.
Channel names, power-up state and "on while recording" are set on the **Power** tab and
saved in the MCU's flash; they survive firmware updates.

Starting recording switches the "on while recording" channels and tells the DJI air unit
the FC is armed. Each step is reported as an event (`REC ON DVR + AIR UNIT`, `REC FAIL …`,
`REC OFF`).

## Radio link

Set on the configurator's Radio link tab (or `LINK_MODE` for the default):

- **LoRa** (default): a Heltec V3 running [`../lora/`](../lora/) at 230400 baud. The radio
  reports its byte budget four times a second and the FC paces telemetry to it. Frames:
  `lib/RocketCore/src/rocket_proto.h` (fast, status, events; commands back in CRSF
  `MSP_WRITE` frames). Repeated commands are ACKed but run once.
- **MAVLink**: MAVLink 2 at 460800 baud for ExpressLRS in MAVLink mode, SiK / RFD900 radios,
  or a ground station on a serial adapter. Telemetry, commands with ACKs, the settings as
  parameters, and RC channels for the arm / find-me switches. See
  [docs/MAVLINK.md](../docs/MAVLINK.md).

The CLI's `linkbaud` and `tlmrate` change the baud and telemetry budget until reboot.

## VTX

With a UART set to "VTX SmartAudio" (one wire to the VTX), the FC reads the VTX's settings and
sets band, channel (or the frequency, for custom bands), power and pit mode from the VTX table
on Camera & VTX. Programs switch pit mode; by default the VTX is in pit mode at power-up and
after landing, and runs when armed. SmartAudio 1.0, 2.0 and 2.1.

## Configurator connection

The USB port carries the text console and MSP v2 together: frames start with `$X`, anything
else is a console line. See [docs/PROTOCOL.md](../docs/PROTOCOL.md).

## Back to Betaflight

The STM32 ROM bootloader can't be overwritten. Put the board in DFU mode and flash
Betaflight with the Betaflight Configurator, or restore a backup you made with:

```sh
dfu-util -a 0 -s 0x08000000:2097152 -U backup.bin     # read
dfu-util -a 0 -s 0x08000000:leave -D backup.bin       # restore
```
