# PRS-FC LoRa ground receiver (CircuitPython, RP2040 + RFM95).
# Same hardware and pins as the projectrocketship-2 ground station.
#
# To the configurator, on the USB "data" port, one packet per line:
#     PRS <rssi dBm> <snr dB> <hex bytes>
# From the configurator:
#     TX:<hex>      send these bytes over LoRa (uplink commands)
#
# The radio settings below MUST match Link > Telemetry > LoRa in the
# configurator (frequency, spreading factor, bandwidth, coding rate).
import time
import board
import busio
import digitalio
import usb_cdc
import adafruit_rfm9x

FREQ_MHZ = 433.175
SPREADING_FACTOR = 9
BANDWIDTH_HZ = 125000
CODING_RATE = 5          # 4/5
TX_POWER_DBM = 17

spi = busio.SPI(board.GP18, MOSI=board.GP19, MISO=board.GP16)
cs = digitalio.DigitalInOut(board.GP8)
reset = digitalio.DigitalInOut(board.GP9)

data = usb_cdc.data
if data is None:
    print("# usb_cdc.data is off: copy boot.py to the board and reset it")


def out(line):
    if data is not None:
        try:
            data.write((line + "\n").encode("ascii"))
        except Exception as exc:  # host not reading
            print("# write error:", exc)
    print(line)


try:
    radio = adafruit_rfm9x.RFM9x(spi, cs, reset, FREQ_MHZ)
    radio.spreading_factor = SPREADING_FACTOR
    radio.signal_bandwidth = BANDWIDTH_HZ
    radio.coding_rate = CODING_RATE
    radio.tx_power = TX_POWER_DBM
    radio.enable_crc = True
    out("# PRS ground receiver ready %.3f MHz SF%d BW%dk" % (FREQ_MHZ, SPREADING_FACTOR, BANDWIDTH_HZ // 1000))
except Exception as exc:
    radio = None
    out("# RADIO INIT FAILED: %s" % exc)

line_buf = bytearray()


def handle_line(text):
    if not text.startswith("TX:") or radio is None:
        return
    hexs = text[3:].strip()
    try:
        payload = bytes(int(hexs[i:i + 2], 16) for i in range(0, len(hexs), 2))
    except ValueError:
        out("# bad TX hex")
        return
    radio.send(payload)
    out("# TX " + hexs)


while True:
    if radio is not None:
        pkt = radio.receive(timeout=0.05, with_header=False)
        if pkt is not None:
            hexs = " ".join("%02X" % b for b in pkt)
            out("PRS %d %.1f %s" % (radio.last_rssi, radio.last_snr, hexs))
    if data is not None and data.in_waiting:
        line_buf.extend(data.read(data.in_waiting))
        while b"\n" in line_buf:
            i = line_buf.index(b"\n")
            raw = bytes(line_buf[:i]).strip()
            del line_buf[:i + 1]
            try:
                handle_line(raw.decode("ascii"))
            except UnicodeError:
                pass
        if len(line_buf) > 512:
            line_buf = bytearray()
