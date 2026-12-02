# Legacy LoRa ground receiver

Superseded by the Heltec ground radio in [`../lora/`](../lora/). Kept for the older `'P'`/`'K'` packet format, which the simulator still uses.

The hardware is the same as the projectrocketship-2 ground station: an RP2040 board and an RFM95 at 433 MHz on SPI (SCK GP18, MOSI GP19, MISO GP16, CS GP8, RESET GP9).

1. **Install firmware:** flash CircuitPython, then copy the `adafruit_rfm9x` library into `lib/`.
2. **Copy the code:** copy `boot.py` and `code.py` to the board, then reset it. `boot.py` turns on the second USB serial port.
3. **Match the radio:** set the radio values at the top of `code.py` to match **Link › Telemetry › LoRa** in the configurator.
4. **Connect:** in the configurator, open **Ground station › Links › LoRa receiver › Connect** and pick the board's *data* port.

The existing projectrocketship-2 ground station also works. It prints bare hex lines, which the configurator reads, but those lines have no RSSI. Its radio settings (433.0 MHz, SF8, 250 kHz) must match the FC as well.

## Line protocol

| Direction | Line |
|---|---|
| receiver → configurator | `PRS <rssi> <snr> <hex>` (or bare `<hex>`), `# comment` |
| configurator → receiver | `TX:<hex>` |

Packet formats live in `web/src/shared/lora.js`: telemetry starts with `P` (0x50), uplink commands with `K` (0x4B).
