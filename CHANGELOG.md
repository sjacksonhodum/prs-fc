# Changelog

What each PRS-FC release brings. Firmware, radios and configurator share one version
number. The configurator shows this list under **Settings → What's new**, and each release on
GitHub uses its section as release notes.

## [Unreleased]

The first release. Everything below is new.

### Flight computer (Foxeer H743)
- Launch, burnout, apogee and landing detection, with a baro backup for launch and apogee
- 16 MB flash log: every IMU sample in flight (1 kHz), GPS, baro, battery, and a system record
  with power outputs, recording state, CPU load and temperatures. Each power-up, arm and
  recording shows as its own log in the configurator
- Settings changed from the configurator and saved on the board: craft name, radio link and
  UARTs, arm and find-me switches, launch and landing detection, battery, GPS, logging rates,
  telemetry rate and the DJI OSD canvas. UART changes apply after a reboot
- Radio link over LoRa (two Heltec V3 radios) or MAVLink 2 (ExpressLRS in MAVLink mode, SiK /
  RFD900): telemetry, commands with confirmations, switches over ExpressLRS, and the settings
  as MAVLink parameters for QGroundControl and Mission Planner
- SmartAudio VTX control (1.0, 2.0, 2.1): band, channel or custom frequency, power and pit
  mode from a Betaflight-style VTX table. Pit mode at power-up and after landing, running
  when armed (editable programs)
- DJI MSP and analog OSD with Pad / Flight / Recovery profiles
- PRS power board: five switched outputs with "on while recording". They start unnamed and
  off; the configurator asks you to name them on first connect, and shows each channel's
  connector (J10–J50)
- First connect after flashing new firmware: a sensor check and accelerometer calibration
- Radio, GPS, OSD and SmartAudio UARTs no longer come up with random signal inversion (the
  STM32 core leaves those options unset), which could make the LoRa radio link unreadable
- Two UARTs set as the radio link are refused, and the Ports tab marks them as duplicates
- Calibration no longer waits for the 20 s timeout at the 1 kHz IMU rate

### Altitude filter, checked against 17 real flights
- Ejection-charge pressure spikes no longer get into the altitude estimate: they were followed
  after 0.2 s, which recorded false apogees (385 m instead of 344 m on one flight)
- The barometer backup no longer calls apogee on a single spiky sample (one flight called it
  1.3 s early when the motor's ejection charge fired)
- Under the parachute the altitude comes from the barometer only: the attitude estimate is
  lost after ejection, and with the accelerometer it swung by hundreds of metres
- Now within about 1 m of the raw data at apogee and 0.3 s of the Nano on apogee time, with
  and without the accelerometer. Tested with real Eggtimer Nano logs from Altimeter Cloud
  (`firmware/tools/replay`)

### Custom boards (STM32F405, F411, F722, F745, H743)
- Base firmware for each MCU (its own section in the flasher, with a how-to popup): flash it, import the pins from Betaflight's `diff all` or a
  board's `config.h` on **Ports & modules → Board pins**, save, reboot. No compiling
- More sensors, detected at boot. IMUs: BMI270, BMI160, LSM6DSL/DSO/DSR, ICM-42605/42622/42686-P, IIM-42652, ICM-20601/20608/20690, MPU9250. Barometers: BMP280/BME280, BMP388/390, BMP581/585, MS5611/5607, LPS22HB/HH
- Board targets: submit a working board from the configurator (it reminds you once the board is set up, showing the pin definitions it will send); merged targets appear in the
  flasher's board search and their pins are applied after flashing
- Compiled and tested on the PC only so far: bench-test before flying

### LoRa radios (Heltec V3)
- Rocket and ground radios with OLED status pages; updates through the flight computer's
  USB, no need to reach the rocket radio's USB-C

### Configurator
- Hosted at https://sjacksonhodum.github.io/prs-fc/ and works offline once opened: the app,
  your firmware downloads and viewed map tiles. Installable as an app
- Firmware update notice when the board or a radio runs older firmware, with the changes
  listed; stable releases and dev builds in the flasher
- Ground station: LoRa, MAVLink and USB links, rocket control, map, video, and a range test
  that logs signal against distance and projects the maximum range
- Log viewer with flight replay: 3D attitude, track and events played back in sync with the
  charts. CSV, JSON and KML export
- Radio link tab (LoRa or MAVLink, switches, RC channels) and a Telemetry tab that decodes
  every frame the FC sent
- Camera & VTX: live VTX state, band / channel / power, VTX table editor with Betaflight
  import and export
- Fields the firmware can't change are locked; the configurator offers a reboot when a
  change needs one
- Settings: theme, auto-reconnect, update channel, offline use, anonymous usage stats,
  What's new
- Report a bug (pre-filled with versions and diagnostics), request a board, board search in
  the flasher
- Simulator: every tab works against a simulated rocket, including the MAVLink link

### Removed
- The ExpressLRS CRSF telemetry mode and the EdgeTX bridge scripts: ExpressLRS now uses its
  MAVLink mode
