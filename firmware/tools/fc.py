#!/usr/bin/env python3
"""Dev helper for the rocket FC over USB.
  python3 tools/fc.py flash        # reboot to DFU (via console) + pio upload
  python3 tools/fc.py cmd status   # run a console command and print the reply
"""
import subprocess, sys, time, os
import serial, serial.tools.list_ports

HERE = os.path.dirname(os.path.abspath(__file__))
PIO = os.path.expanduser("~/.platformio/penv/bin/pio")

def port():
    for p in serial.tools.list_ports.comports():
        # match by name: the TX16S radio uses the same STM32 VID:PID
        if p.vid == 0x0483 and p.pid == 0x5740 and "FOXEER" in (p.product or p.description or "").upper():
            return p.device
    return None

def dfu_present():
    return b"0483:df11" in subprocess.run(["lsusb"], capture_output=True).stdout

def wait_port(t=10):
    t0 = time.time()
    while time.time() - t0 < t:
        p = port()
        if p:
            time.sleep(0.8)
            return p
        time.sleep(0.2)
    return None

def cmd(c, wait=1.5):
    p = wait_port()
    if not p:
        sys.exit("FC not found on USB")
    s = serial.Serial(p, 115200, timeout=0.2)
    time.sleep(0.3)
    s.read(65536)
    s.write((c + "\r\n").encode())
    t0, out = time.time(), b""
    while time.time() - t0 < wait:
        out += s.read(65536)
    s.close()
    return out.decode(errors="replace")

def flash():
    if not dfu_present():
        p = port()
        if not p:
            sys.exit("FC not found (plug in USB, or hold BOOT for DFU)")
        try:
            s = serial.Serial(p, 115200, timeout=0.2)
            s.write(b"dfu\r\n")
            time.sleep(0.3)
            s.close()
        except Exception:
            pass
        for _ in range(50):
            if dfu_present():
                break
            time.sleep(0.2)
    r = subprocess.run([PIO, "run", "-t", "upload", "-d", os.path.dirname(HERE)], capture_output=True, text=True)
    ok = "File downloaded successfully" in r.stdout
    print("flash OK" if ok else r.stdout[-2000:])
    if ok:
        print("FC back on", wait_port(15))
    return ok

if __name__ == "__main__":
    if sys.argv[1] == "flash":
        sys.exit(0 if flash() else 1)
    elif sys.argv[1] == "cmd":
        print(cmd(" ".join(sys.argv[2:]), float(os.environ.get("WAIT", "2"))))
