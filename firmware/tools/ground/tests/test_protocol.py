"""Cross-checks the Python protocol against the real C++ firmware encoder.
Run:  python3 -m pytest ground/tests   (or just: python3 ground/tests/test_protocol.py)
"""
import os
import random
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "firmware", "tools", "ground"))

import rocket_protocol as rp  # noqa: E402

HOST = os.path.join(ROOT, "firmware", "test", "host")
TOOL = os.path.join(HOST, "proto_tool")


def tool(*args):
    subprocess.run(["make", "-s", "-C", HOST, "proto_tool"], check=True)
    return subprocess.run([TOOL, *args], check=True, capture_output=True, text=True).stdout


class CrossLanguage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.frames = {}
        for line in tool("gen").split("\n"):
            if line.strip():
                tag, hx = line.split()
                cls.frames[tag] = bytes.fromhex(hx)

    def decode_one(self, raw):
        p = rp.CrsfParser()
        msgs = p.feed(raw)
        self.assertEqual(len(msgs), 1)
        return rp.decode(*msgs[0])

    def test_fast(self):
        f = self.decode_one(self.frames["fast"])
        self.assertIsInstance(f, rp.Fast)
        self.assertEqual((f.seq, f.t_ms, f.state, f.flags), (200, 4000000000, 5, 0x8123))
        self.assertAlmostEqual(f.alt_m, 1534.12)
        self.assertAlmostEqual(f.vel_ms, -21.4)
        self.assertEqual(f.acc_g, (-1.5, 0.002, 15.999))
        self.assertEqual(f.gyro_dps, (-1234.5, 0.1, 2000.0))
        self.assertEqual(f.pressure_pa, 84123)
        self.assertAlmostEqual(f.tilt_deg, 90.5)
        self.assertAlmostEqual(f.vbat_v, 16.42)
        self.assertEqual(f.quat, (0.7071, -0.7071, 0.0001, -0.0001))
        self.assertEqual(f.state_name, "DESCENT")
        self.assertIn("SIM", rp.flags_text(f.flags))

    def test_status(self):
        s = self.decode_one(self.frames["status"])
        self.assertIsInstance(s, rp.Status)
        self.assertAlmostEqual(s.lat, 37.5551234)
        self.assertAlmostEqual(s.lon, -122.1234567)
        self.assertAlmostEqual(s.gps_alt_m, 1020.5)
        self.assertEqual((s.sats, s.fix_type, s.rssi_dbm, s.lq, s.flash_pct), (17, 3, -95, 87, 42))
        self.assertAlmostEqual(s.baro_temp_c, -5.12)
        self.assertEqual(s.gps_unix, 1800000000)
        self.assertAlmostEqual(s.flight_time_s, 199.9)
        self.assertEqual(rp.RESET_REASONS[s.reset_reason], "WATCHDOG")

    def test_event(self):
        e = self.decode_one(self.frames["event"])
        self.assertEqual((e.code_name, e.value, e.text), ("APOGEE", -42, "APOGEE 1534M T+14.2S"))

    def test_command_python_to_cpp(self):
        for cmd, arg, key, seq in [(rp.CMD_ERASE_LOG, 0, rp.DANGER_KEY, 7), (rp.CMD_ARM, -123456, 0, 255)]:
            out = tool("parsecmd", rp.build_command(cmd, arg, key, seq).hex()).split()
            self.assertEqual(list(map(int, out)), [cmd, key, arg, seq])

    def test_parser_resync_under_noise(self):
        rnd = random.Random(1)
        good = self.frames["fast"] + self.frames["status"] + self.frames["event"]
        stream = bytearray()
        for _ in range(200):
            stream += bytes(rnd.randrange(256) for _ in range(rnd.randrange(0, 20)))
            stream += good
        p = rp.CrsfParser()
        msgs = []
        # feed in random chunk sizes like a serial port would
        i = 0
        while i < len(stream):
            k = rnd.randrange(1, 64)
            msgs += p.feed(bytes(stream[i:i + k]))
            i += k
        decoded = [rp.decode(*m) for m in msgs]
        n_fast = sum(isinstance(d, rp.Fast) for d in decoded)
        # Random noise can occasionally swallow a frame start, but nearly all must survive
        self.assertGreaterEqual(n_fast, 195)
        self.assertGreaterEqual(sum(isinstance(d, rp.Event) for d in decoded), 195)

    def test_standard_frames(self):
        import struct
        gps = rp.build_frame(rp.T_GPS, struct.pack(">iiHHHB", 375551234, -1221234567, 1234, 9000, 2020, 12))
        m = self.decode_one(gps)
        self.assertAlmostEqual(m.lat, 37.5551234)
        self.assertEqual((m.alt_m, m.sats), (1020, 12))
        baro = self.decode_one(rp.build_frame(rp.T_BARO_ALT, struct.pack(">H", 0x8000 | 3000)))
        self.assertEqual(baro.alt_m, 3000)


if __name__ == "__main__":
    unittest.main(verbosity=2)
