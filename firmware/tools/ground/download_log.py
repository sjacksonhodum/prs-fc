#!/usr/bin/env python3
"""
Download the flight log from the rocket's onboard flash over USB.

  python3 download_log.py                       # auto-detect port
  python3 download_log.py --port /dev/ttyACM0 --plot
  python3 download_log.py --erase               # erase AFTER a verified download

Writes ground/flights/<date_time>/:
  samples.csv  - every logged sample (100 Hz in flight, 2 Hz on the pad)
  events.csv   - launch / apogee / landing / errors
  boots.csv    - each power-up (reset reason, boot count)
  flight_N.csv - each detected flight cut out separately
  summary.txt  - apogee, max speed, max accel, times, landing coordinates
"""
from __future__ import annotations

import argparse
import csv
import datetime
import os
import sys
import time

import serial
import serial.tools.list_ports

HERE = os.path.dirname(os.path.abspath(__file__))
STATES = ["BOOT", "CALIB", "PAD", "BOOST", "COAST", "DESCENT", "LANDED"]


def find_port():
    for p in serial.tools.list_ports.comports():
        # the TX16S radio has the same STM32 VID:PID, so match the FC by name
        if p.vid == 0x0483 and "FOXEER" in (p.product or p.description or "").upper():
            return p.device
    return None


def talk(ser, cmd, until, timeout):
    ser.reset_input_buffer()
    ser.write((cmd + "\r\n").encode())
    lines, t0, buf = [], time.time(), b""
    while time.time() - t0 < timeout:
        chunk = ser.read(65536)
        if chunk:
            t0 = time.time()                  # timeout = idle time
            buf += chunk
            *done, buf = buf.split(b"\n")
            for l in done:
                s = l.decode("ascii", "replace").strip()
                lines.append(s)
                if s.startswith(until):
                    return lines
    raise TimeoutError(f"no '{until}' from rocket (got {len(lines)} lines)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port")
    ap.add_argument("--plot", action="store_true")
    ap.add_argument("--erase", action="store_true", help="erase the rocket's log after a good download")
    a = ap.parse_args()

    port = a.port or find_port()
    if not port:
        sys.exit("rocket not found - plug in USB (or pass --port)")
    ser = serial.Serial(port, 115200, timeout=0.2)
    time.sleep(0.3)
    print(f"connected {port}, downloading...")
    lines = talk(ser, "dump", "#END", timeout=10)

    out = os.path.join(HERE, "flights", datetime.datetime.now().strftime("%Y-%m-%d_%H-%M-%S"))
    os.makedirs(out, exist_ok=True)
    hdr = {}
    rows = {"S": [], "E": [], "B": []}
    for l in lines:
        if l.startswith("#") and "," in l and l[1] in "SEB":
            hdr[l[1]] = l[1:].split(",")[1:]
        elif l[:2] in ("S,", "E,", "B,"):
            rows[l[0]].append(l.split(",")[1:])
    end = next((l for l in lines if l.startswith("#END")), "#END bad=?")
    names = {"S": "samples.csv", "E": "events.csv", "B": "boots.csv"}
    for k, fn in names.items():
        with open(os.path.join(out, fn), "w", newline="") as f:
            w = csv.writer(f)
            if k in hdr:
                w.writerow(hdr[k])
            w.writerows(rows[k])
    print(f"{len(rows['S'])} samples, {len(rows['E'])} events, {len(rows['B'])} boots  ({end})")

    # ---- split into flights (contiguous runs of BOOST/COAST/DESCENT + context)
    cols = hdr.get("S", [])
    ix = {n: i for i, n in enumerate(cols)}
    flights, cur = [], None
    for r in rows["S"]:
        st = int(r[ix["state"]])
        inflight = 3 <= st <= 5
        if inflight and cur is None:
            cur = []
        if cur is not None:
            cur.append(r)
            if not inflight and len(cur) > 1 and st == 6:
                flights.append(cur)
                cur = None
    if cur:
        flights.append(cur)

    summary = [f"Downloaded {datetime.datetime.now()}  from {port}", end, ""]
    for n, fl in enumerate(flights, 1):
        fn = os.path.join(out, f"flight_{n}.csv")
        with open(fn, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(cols)
            w.writerows(fl)
        t0 = int(fl[0][ix["t_ms"]])
        alt = [float(r[ix["alt_m"]]) for r in fl]
        vel = [float(r[ix["vel_ms"]]) for r in fl]
        acc = [(float(r[ix["ax_g"]]) ** 2 + float(r[ix["ay_g"]]) ** 2 + float(r[ix["az_g"]]) ** 2) ** 0.5 for r in fl]
        ia = max(range(len(alt)), key=alt.__getitem__)
        last = fl[-1]
        summary += [
            f"FLIGHT {n}",
            f"  apogee        {alt[ia]:.1f} m  ({alt[ia] * 3.28084:.0f} ft) at T+{(int(fl[ia][ix['t_ms']]) - t0) / 1000:.1f} s",
            f"  max speed     {max(vel):.1f} m/s  (Mach {max(vel) / 343:.2f})",
            f"  max accel     {max(acc):.1f} g",
            f"  duration      {(int(last[ix['t_ms']]) - t0) / 1000:.1f} s",
            f"  last position {last[ix['lat']]}, {last[ix['lon']]}",
            "",
        ]
    ev_rows = rows["E"]
    if ev_rows:
        summary.append("EVENTS")
        for e in ev_rows:
            summary.append(f"  t={int(e[1]) / 1000:9.2f}s  {e[-1]}")
    text = "\n".join(summary)
    open(os.path.join(out, "summary.txt"), "w").write(text)
    print(text)
    print(f"\nsaved to {out}")

    if a.plot and flights:
        import matplotlib.pyplot as plt
        for n, fl in enumerate(flights, 1):
            t0 = int(fl[0][ix["t_ms"]])
            t = [(int(r[ix["t_ms"]]) - t0) / 1000 for r in fl]
            fig, axs = plt.subplots(3, 1, sharex=True, figsize=(10, 8))
            axs[0].plot(t, [float(r[ix["alt_m"]]) for r in fl]); axs[0].set_ylabel("alt (m)")
            axs[1].plot(t, [float(r[ix["vel_ms"]]) for r in fl], color="tab:orange"); axs[1].set_ylabel("vel (m/s)")
            for c in ("ax_g", "ay_g", "az_g"):
                axs[2].plot(t, [float(r[ix[c]]) for r in fl], label=c)
            axs[2].set_ylabel("accel (g)"); axs[2].legend(); axs[2].set_xlabel("time since launch (s)")
            fig.suptitle(f"Flight {n}")
            fig.savefig(os.path.join(out, f"flight_{n}.png"), dpi=120)
        plt.show()

    if a.erase:
        if "bad=" in end and len(rows["S"]) > 0:
            if input("Erase the rocket's log now? type YES: ") == "YES":
                talk(ser, "erase YES", "[", timeout=3)
                print("erase started (takes up to a minute; status shows 'erasing=1' meanwhile)")
        else:
            print("not erasing: download looked incomplete")


if __name__ == "__main__":
    main()
