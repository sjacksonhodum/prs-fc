# Firmware: Foxeer H743

PlatformIO, STM32 Arduino core.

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
| `include/config.h` | User settings: link mode, UARTs, OSD, GPS, battery, logging, launch detection |
| `include/boards/` | Per-board pin maps and pad tables, selected by `-DBOARD_<NAME>` ([porting](../docs/PORTING.md)) |
| `lib/RocketCore/` | Hardware-independent core: flight logic, Kalman filter, AHRS, CRSF, radio protocol, log format (tested on the PC) |
| `src/main.cpp` | Main loop |
| `src/imu.* baro.* gps.* power.* beeper.*` | Drivers (MPU6000 / ICM42688P, DPS310, u-blox / NMEA) |
| `src/flashlog.* logger.*` | 16 MB flash log |
| `src/link.*` | Radio link (LoRa or ELRS) |
| `src/osd*` | DJI MSP DisplayPort and analog AT7456E OSD |
| `src/msp_host.*` | Configurator protocol on the USB port |
| `src/pdb.*` | Power board outputs |
| `src/io_core.*`, `src/io/`, `src/logic/` | GPIO, DVR trigger, LEDs, programs |
| `test/host/` | PC tests |
| `tools/` | `fc.py` (flash, commands), ground scripts (log download, link test) |

## Pins

| Function | Pads | MCU |
|---|---|---|
| IMU (SPI2) | on board | PB13/14/15, CS PB12 |
| Baro DPS310 (I2C1) | on board | PB8 / PB9 |
| Flash W25Q128 (SPI3) | on board | PC10/11/12, CS PA15 |
| Analog OSD AT7456E (SPI1) | on board | PA5/6/7, CS PA4 |
| Link radio | T7 / R7 | UART7 PE8 / PE7 |
| DJI MSP OSD | T2 / R2 | USART2 PA2 / PA3 |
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

| ESC pin | FC pad | MCU | Channel | Default |
|---|---|---|---|---|
| 6 | M4 | PB1 | CH1 | Video TX, on at power-up |
| 7 | Curr | PC2 | CH2 | off |
| 8 | R8 | PE0 | CH3 | DVR, on while recording |
| 3 | M1 | PB4 | CH4 | off |
| 4 | M2 | PB5 | CH5 | off |
| 5 | M3 | PB0 | CH6 (pyro) | held low, never driven |

All six pins are driven low at boot. Current sensing is off because CH2 uses the Curr pin.
Channel names, power-up state and "on while recording" are set on the **Power** tab and
saved in the MCU's flash; they survive firmware updates.

Starting recording switches the "on while recording" channels and tells the DJI air unit
the FC is armed. Each step is reported as an event (`REC ON DVR + AIR UNIT`, `REC FAIL …`,
`REC OFF`).

## Radio link

`LINK_MODE` in `config.h`:

- **`LINK_MODE_LORA`** (default): a Heltec V3 running [`../lora/`](../lora/) at 230400 baud.
  The radio reports its byte budget four times a second and the FC paces telemetry to it.
- **`LINK_MODE_CRSF`**: an ELRS receiver at 420000 baud, with the EdgeTX bridge in
  [`../radio/`](../radio/).

Both carry the same frames (`lib/RocketCore/src/rocket_proto.h`): fast (altitude, speed,
IMU, attitude, battery), status (GPS, maxima, health) and events. Commands come up in
CRSF `MSP_WRITE` frames: ping, zero altitude, logging, locator beeper, arm, record and
outputs, plus erase, reboot and sim behind a key. Repeats are ACKed but not run twice.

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
