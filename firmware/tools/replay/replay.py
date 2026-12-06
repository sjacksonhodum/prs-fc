#!/usr/bin/env python3
"""Replay real altimeter logs through PRS-FC's flight core (lib/RocketCore).

Downloads public Eggtimer Nano flights from the Altimeter Cloud API (free for
non-commercial use, no key needed), feeds the raw baro altitude (and the
accelerometer, in "imu" mode) into FlightComputer, and compares launch,
apogee and tracking with the raw data and the Nano's own filter.

  python3 tools/replay/replay.py                 # the flights from the TRF thread
  python3 tools/replay/replay.py 3167 3245 --plot
Flights are cached in tools/replay/.cache (not committed).
"""
import argparse, csv, json, os, subprocess, sys, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CORE = os.path.join(HERE, '..', '..', 'lib', 'RocketCore', 'src')
CACHE = os.path.join(HERE, '.cache')
API = 'https://www.altimetercloud.com/api/flight_info/?id={}'
# Flights Neil Bowen charted in the rocketryforum.com thread (Dec 2026).
DEFAULT = [3056, 3057, 3059, 3155, 3156, 3165, 3166, 3167, 3168, 3214, 3245, 3246, 3247, 3248, 3250, 3251, 3252]

def get(url, path):
    if not os.path.exists(path):
        req = urllib.request.Request(url, headers={'User-Agent': 'prs-fc-replay'})
        with urllib.request.urlopen(req, timeout=30) as r, open(path, 'wb') as f:
            f.write(r.read())
    return path

def build():
    exe = os.path.join(CACHE, 'replay')
    src = [os.path.join(HERE, 'replay.cpp'), os.path.join(CORE, 'flight.cpp'), os.path.join(CORE, 'ahrs.cpp')]
    if not os.path.exists(exe) or any(os.path.getmtime(s) > os.path.getmtime(exe) for s in src + [os.path.join(CORE, 'flight.h')]):
        subprocess.check_call(['c++', '-std=gnu++17', '-O2', '-I', CORE, *src, '-o', exe])
    return exe

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*', type=int)
    ap.add_argument('--plot', action='store_true', help='write plot_<id>.png into the cache folder (needs matplotlib)')
    a = ap.parse_args()
    os.makedirs(CACHE, exist_ok=True)
    exe = build()
    print(f"{'flight':>6} {'Nano apogee':>16} | {'PRS-FC baro only':>22} | {'PRS-FC baro + accel':>22}")
    for fid in a.ids or DEFAULT:
        info = json.load(open(get(API.format(fid), os.path.join(CACHE, f'{fid}.json'))))['flight']
        log = get(info['csv_url'], os.path.join(CACHE, f'{fid}.csv'))
        res = {}
        for mode in ('baro', 'imu'):
            out = os.path.join(CACHE, f'{fid}_{mode}.csv')
            with open(out, 'w') as f:
                r = subprocess.run([exe, log, mode], stdout=f, stderr=subprocess.PIPE, text=True)
            alt, _, apo = r.stderr.split()
            res[mode] = f"{float(alt):6.1f} m @ {apo.split('@')[1]:>5} ms"
        print(f"{fid:>6} {info['apogee']:6.1f} m @ {int(info['apogee_time']):>5} ms | {res['baro']:>22} | {res['imu']:>22}")
        if a.plot:
            plot(fid)

def plot(fid):
    import matplotlib; matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    load = lambda m: list(csv.DictReader(open(os.path.join(CACHE, f'{fid}_{m}.csv'))))
    b, i = load('baro'), load('imu')
    t = [float(x['t']) / 1000 for x in b]
    fig, ax = plt.subplots(figsize=(11, 5))
    ax.plot(t, [float(x['raw']) for x in b], color='#bbb', lw=0.8, label='raw baro altitude')
    ax.plot(t, [float(x['nano']) for x in b], lw=1.2, label='Nano filter')
    ax.plot(t, [float(x['prs']) for x in b], lw=1.2, label='PRS-FC (baro only)')
    ax.plot(t, [float(x['prs']) for x in i], lw=1.2, label='PRS-FC (baro + accel)')
    ax.set_xlabel('s'); ax.set_ylabel('m'); ax.grid(alpha=0.3); ax.legend(fontsize=8); ax.set_title(f'flight {fid}')
    fig.tight_layout(); fig.savefig(os.path.join(CACHE, f'plot_{fid}.png'), dpi=80); plt.close(fig)

if __name__ == '__main__':
    main()
