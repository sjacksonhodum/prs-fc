# Changelog

What each PRS-FC release brings. Firmware, radios and configurator share one
version number. The configurator shows this list under **Settings → What's new**,
and each release on GitHub uses its section as release notes.

## [Unreleased]

### Added
- Version numbers for the firmware, radios and configurator, shown everywhere a version appears
- Stable releases from git tags, with these notes; dev builds from `main` stay available in the flasher
- Configurator: "update available" notice when the flight computer or a radio runs older firmware
- Configurator: What's new page listing every release
- Configurator: Report a bug button that pre-fills versions and diagnostics, plus a GitHub bug report form

## [0.1.0] - 2026-12-03

First public version.

### Added
- Foxeer H743 firmware: launch, burnout, apogee and landing detection, 16 MB flash log
  (1 kHz IMU in flight, system record with outputs, recording, CPU and temperatures)
- LoRa telemetry and commands through two Heltec V3 radios, with radio updates through the FC
- DJI MSP and analog OSD with Pad / Flight / Recovery profiles
- PRS power board: five switched outputs with "on while recording"
- Configurator: ground station, log viewer, OSD and font editor, CLI, firmware flasher, simulator
- Configurator: Settings tab (theme, auto-reconnect, anonymous usage stats)
- Board requests from the configurator, board search in the flasher, porting guide
- Hosted configurator on GitHub Pages, built and tested on every push

### Fixed
- Calibration could wait for the 20 s timeout at the 1 kHz IMU rate
