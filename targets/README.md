# Board targets

Each file is a flight controller that runs PRS-FC through one of the generic firmwares
(STM32F405, F411, F722, F745, H743): the firmware plus this pin map. Merged targets appear in
the configurator's Firmware flasher, and flashing one applies its pins automatically.

To add a board, set it up in the configurator (Firmware flasher → Custom board, then
**Ports & modules → Board pins**), check it works, then **Submit as target**. Or write the file
by hand from `_example.json`. See [docs/CUSTOM_TARGETS.md](../docs/CUSTOM_TARGETS.md).

Rules (checked automatically on every pull request):
- File name: the id in lower case, `.json`
- `status`: `community` (works for the person who submitted it) or `verified` (checked by a maintainer)
- Pins as `PA4`; `null` for not connected
