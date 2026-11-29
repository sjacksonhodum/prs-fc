"""Tests radio/SCRIPTS/TELEMETRY/rocket.lua against the real firmware encoder (C++)
and the ground-station decoder (Python). Run: python3 radio/test/test_bridge.py"""
import os, random, subprocess, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "firmware", "tools", "ground"))
import rocket_protocol as rp

HOST = os.path.join(ROOT, "firmware", "test", "host")
subprocess.run(["make", "-s", "-C", HOST, "proto_tool"], check=True)
gen = subprocess.run([os.path.join(HOST, "proto_tool"), "gen"], capture_output=True, text=True, check=True).stdout
frames = {l.split()[0]: bytes.fromhex(l.split()[1]) for l in gen.splitlines() if l.strip()}

lines = []
# downlink: EdgeTX hands Lua [type][payload] (no sync/len/crc)
for _ in range(5):
    for tag in ("fast", "status", "event"):
        f = frames[tag]
        lines.append("DOWN " + f[2:-1].hex())
# uplink: PC writes command frames with noise in between
cmds = [(rp.CMD_ERASE_LOG, 0, rp.DANGER_KEY, 11), (rp.CMD_ARM, 1, 0, 12), (rp.CMD_FINDME, 0, 0, 13)]
rnd = random.Random(5)
for c in cmds:   # one UP line per command = released ~0.8 s apart, like separate clicks
    up = bytes(rnd.randrange(256) for _ in range(rnd.randrange(0, 6))) + rp.build_command(*c)
    lines.append("UP " + up.hex())
# a flood: the same command 20x at once must be collapsed (guard against link flooding)
lines.append("UP " + (rp.build_command(rp.CMD_PING, 0, 0, 0) * 20).hex())

def run_script(rel):
    o = subprocess.run(["lua", os.path.join(ROOT, "radio", "test", "harness.lua"),
                        os.path.join(ROOT, "radio", rel), os.path.join(ROOT, "radio")],
                       input="\n".join(lines) + "\n", capture_output=True, text=True)
    if o.returncode:
        sys.exit(f"lua error in {rel}:\n" + o.stderr)
    return o

all_ok = True
for rel in ("SCRIPTS/FUNCTIONS/rktlnk.lua",):
  print(f"--- {rel}")
  out = run_script(rel)
  ok = True

  pc = b"".join(bytes.fromhex(l[3:]) for l in out.stdout.splitlines() if l.startswith("PC "))
  msgs = [rp.decode(t, p) for t, p in rp.CrsfParser().feed(pc)]
  counts = {n: sum(isinstance(m, c) for m in msgs) for n, c in (("fast", rp.Fast), ("status", rp.Status), ("event", rp.Event))}
  print("downlink decoded by ground station:", counts)
  ok &= counts == {"fast": 5, "status": 5, "event": 5}
  f = next(m for m in msgs if isinstance(m, rp.Fast))
  ok &= abs(f.alt_m - 1534.12) < 1e-6 and f.quat == (0.7071, -0.7071, 0.0001, -0.0001)
  s = next(m for m in msgs if isinstance(m, rp.Status))
  ok &= abs(s.lon + 122.1234567) < 1e-9

  pushes = [l.split()[1:] for l in out.stdout.splitlines() if l.startswith("PUSH")]
  print("uplink pushed to ELRS:", len(pushes))
  ok &= len(pushes) == 4            # 3 commands + the flood collapsed to 1
  for (cmd_t, hexdata), c in zip(pushes[:3], cmds):
      # EdgeTX sends [0xEE][len][cmd][data][crc]; ELRS hands the FC the same type+payload
      frame = rp.build_frame(int(cmd_t), bytes.fromhex(hexdata), sync=0xEE)
      r = subprocess.run([os.path.join(HOST, "proto_tool"), "parsecmd", frame.hex()], capture_output=True, text=True)
      got = list(map(int, r.stdout.split())) if r.returncode == 0 else None
      print("  firmware parsed:", got, "expected", [c[0], c[2], c[1], c[3]])
      ok &= got == [c[0], c[2], c[1], c[3]]
  print("  PASS" if ok else "  FAIL")
  all_ok &= ok
# display scripts: must run cleanly, well under EdgeTX's 20 000-instruction limit,
# with sensors present and with no telemetry at all
for rel in ("WIDGETS/Rocket/main.lua", "SCRIPTS/TELEMETRY/rocket.lua"):
    for sens in ("present", "none"):
        env = dict(os.environ, SENSORS=sens)
        o = subprocess.run(["lua", os.path.join(ROOT, "radio", "test", "harness.lua"),
                            os.path.join(ROOT, "radio", rel), os.path.join(ROOT, "radio")],
                           input="DOWN 0102\n", capture_output=True, text=True, env=env)
        worst = [l for l in o.stdout.splitlines() if l.startswith("WORST")]
        good = o.returncode == 0 and worst and int(worst[0].split()[1]) < 20000
        print(f"--- {rel} (sensors {sens}): {'PASS' if good else 'FAIL'} {worst} {o.stderr.strip()[-200:]}")
        all_ok &= bool(good)
sys.exit(0 if all_ok else 1)
