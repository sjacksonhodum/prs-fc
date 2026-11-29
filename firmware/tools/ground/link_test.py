#!/usr/bin/env python3
"""
Radio link test (ELRS Airport): listens to the TX module on USB, reports what
arrives, and checks the uplink by sending a harmless command and waiting for
the rocket's ACK.

  python3 link_test.py                     # auto-detect the CP210x (Ranger)
  python3 link_test.py --port /dev/ttyUSB0 --baud 460800 --seconds 20
"""
import argparse
import collections
import sys
import time

import serial
import serial.tools.list_ports

import rocket_protocol as rp


def find_port():
    for p in serial.tools.list_ports.comports():
        if "TX16S" in (p.product or "") or "EdgeTX" in (p.manufacturer or ""):
            return p.device          # radio running the rktlnk.lua bridge
    for p in serial.tools.list_ports.comports():
        if p.vid == 0x10C4:          # CP210x on an ELRS TX module (Airport mode)
            return p.device
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port")
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--seconds", type=float, default=15)
    ap.add_argument("--airport", action="store_true", help="ELRS Airport link: send a heartbeat ping every 2 s")
    a = ap.parse_args()
    port = a.port or find_port()
    if not port:
        sys.exit("TX module not found on USB (is the Ranger's USB-C plugged in?)")

    s = serial.Serial()
    s.port, s.baudrate, s.timeout = port, a.baud, 0.05
    s.dtr = False                    # don't reset the ESP32
    s.rts = False
    s.open()
    print(f"listening on {port} @ {a.baud} for {a.seconds:.0f}s ...")

    parser = rp.CrsfParser()
    counts = collections.Counter()
    nbytes = 0
    last_fast = None
    fast_seq = []
    ack = None
    sent_at = None
    t0 = time.time()
    seq = 77
    last_ping = 0.0
    while time.time() - t0 < a.seconds:
        data = s.read(4096)
        nbytes += len(data)
        for ftype, payload in parser.feed(data):
            msg = rp.decode(ftype, payload)
            name = type(msg).__name__ if msg else f"type_0x{ftype:02X}"
            counts[name] += 1
            if isinstance(msg, rp.Fast):
                last_fast = msg
                fast_seq.append(msg.seq)
            if isinstance(msg, rp.Event):
                print(f"  event: {msg.text}")
                if msg.code in (12, 13) and msg.value == rp.CMD_FINDME:
                    ack = (msg.text, time.time() - sent_at if sent_at else 0)
        # after 3 s of listening, send the uplink test (repeat until ACKed)
        el = time.time() - t0
        if el > 3 and ack is None and (sent_at is None or time.time() - sent_at > 1.5):
            s.write(rp.build_command(rp.CMD_FINDME, 0, 0, seq))
            if sent_at is None:
                print("  sending uplink test (find-me OFF) ...")
            sent_at = time.time()
        # Airport mode only: heartbeat (max one per 2 s) so the rocket shows LINK.
        # Through the TX16S bridge it is NOT needed, and every uplink command costs
        # ELRS downlink slots for its acknowledgement - so don't waste them.
        if a.airport and time.time() - last_ping > 2.0:
            s.write(rp.build_command(rp.CMD_PING, 0, 0, 0))
            last_ping = time.time()

    dur = time.time() - t0
    print("\n=== DOWNLINK (rocket -> ground) ===")
    print(f"bytes received: {nbytes}  ({nbytes / dur:.0f} B/s)   CRC errors: {parser.crc_errors}")
    for k, v in counts.most_common():
        print(f"  {k:12s} {v:5d}  ({v / dur:.1f}/s)")
    if fast_seq:
        lost = sum(((b - a) & 0xFF) - 1 for a, b in zip(fast_seq, fast_seq[1:]) if 1 < ((b - a) & 0xFF) < 50)
        print(f"fast-frame loss: {lost}/{len(fast_seq) + lost}  ({100 * lost / (len(fast_seq) + lost):.1f}%)")
    if last_fast:
        print(f"rocket state {last_fast.state_name}, alt {last_fast.alt_m:.2f} m, vbat {last_fast.vbat_v:.2f} V, "
              f"flags: {rp.flags_text(last_fast.flags)}")
    print("\n=== UPLINK (ground -> rocket) ===")
    if ack:
        print(f"OK: '{ack[0]}'  (round trip {ack[1] * 1000:.0f} ms)")
    else:
        print("NO ACK received - uplink not working (or no downlink to carry the ACK)")
    if nbytes == 0:
        print("\nNothing received at all. Check: TX16S on and on the ROCKET model; Special Function\n"
              "'Lua Script rktlnk' enabled; SYS > Hardware > USB-VCP = LUA and USB in 'USB Serial (VCP)';\n"
              "ExpressLRS Lua script closed; rocket powered and linked (receiver LED solid).")


if __name__ == "__main__":
    main()
