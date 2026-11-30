"""
ProjectRocketship-3 telemetry protocol (Python side).

Mirror of firmware/lib/RocketCore/src/{crsf,rocket_proto}.{h,cpp}.
Keep the two in sync - tests/test_protocol.py cross-checks them against the
real C++ encoder.

Everything arrives as CRSF frames:   [sync][len][type][payload...][crc8]
  * standard frames (big-endian): GPS 0x02, vario 0x07, battery 0x08,
    baro alt 0x09, link stats 0x14, attitude 0x1E, flight mode 0x21
  * our frames: type 0x80, payload[0] = sub-type 'F' fast / 'S' status /
    'E' event, little-endian fields
"""
from __future__ import annotations

import struct
from dataclasses import dataclass, field, asdict
from typing import Optional

# ----------------------------------------------------------------- constants
SYNC_BYTES = {0xC8, 0xEA, 0xEC, 0xEE}
ADDR_FC, ADDR_RADIO = 0xC8, 0xEA
MAX_FRAME = 64

T_GPS, T_VARIO, T_BATTERY, T_BARO_ALT = 0x02, 0x07, 0x08, 0x09
T_LINK_STATS, T_RC, T_ATTITUDE, T_FLIGHT_MODE = 0x14, 0x16, 0x1E, 0x21
T_MSP_REQ, T_MSP_WRITE, T_CUSTOM = 0x7A, 0x7C, 0x80

SUB_FAST, SUB_STATUS, SUB_EVENT = 0x46, 0x53, 0x45
SUB_RADIO = 0x4C   # rocket LoRa radio -> FC only (RadioStatus), never on the downlink
MSP_ROCKET_CMD = 250
DANGER_KEY = 0x5AFE

STATES = ["BOOT", "CALIB", "PAD", "BOOST", "COAST", "DESCENT", "LANDED"]

FLAG_NAMES = [
    "IMU_OK", "BARO_OK", "GPS_PRESENT", "GPS_FIX", "FLASH_OK", "LOGGING", "LOG_FULL", "LINK",
    "ARMED", "ACCEL_SAT", "LOW_BATT", "WARM_RESTART", "PAD_POS_SET", "OSD_LINK", "FINDME", "SIM",
]
FLAG = {n: 1 << i for i, n in enumerate(FLAG_NAMES)}

RESET_REASONS = ["POWER-ON", "RESET-PIN", "BROWNOUT", "WATCHDOG", "SOFTWARE", "OTHER"]
SEVERITY = ["INFO", "WARN", "CRIT"]

CMD_PING, CMD_ZERO_BARO, CMD_LOG_START, CMD_LOG_STOP, CMD_FINDME = 1, 2, 3, 4, 5
CMD_ERASE_LOG, CMD_REBOOT, CMD_ARM, CMD_SIM_START = 6, 7, 8, 9
CMD_RECORD = 10   # arg 1 = start recording, 0 = stop
CMD_OUTPUT = 11   # power board output: arg = channel 1..5 | 0x100 for on

EVENT_CODES = {
    1: "BOOT", 2: "CALIBRATED", 3: "LAUNCH", 4: "BURNOUT", 5: "APOGEE", 6: "LANDED",
    7: "FALSE_LAUNCH", 8: "SENSOR_FAIL", 9: "SENSOR_RECOVER", 10: "LOG_FULL", 11: "WARM_RESTART",
    12: "CMD_ACK", 13: "CMD_REJECT", 14: "GPS_FIX", 15: "GPS_LOST", 16: "LOW_BATT", 17: "ARMED",
    18: "DISARMED", 19: "INFO",
}

FAST_FMT = "<BBIBHih3h3hIHHh4h"      # incl. sub-type byte
STATUS_FMT = "<BBIiiiHHBBBihHhhHBbBBBHHIHH"
EVENT_HDR_FMT = "<BBIBBi"
FAST_SIZE = struct.calcsize(FAST_FMT)
STATUS_SIZE = struct.calcsize(STATUS_FMT)
assert FAST_SIZE == 45 and STATUS_SIZE == 56

# ----------------------------------------------------------------- CRC
_CRC_TABLE = []
for _i in range(256):
    _c = _i
    for _ in range(8):
        _c = ((_c << 1) ^ 0xD5) & 0xFF if _c & 0x80 else (_c << 1) & 0xFF
    _CRC_TABLE.append(_c)


def crc8(data: bytes) -> int:
    c = 0
    for b in data:
        c = _CRC_TABLE[c ^ b]
    return c


def build_frame(ftype: int, payload: bytes, sync: int = ADDR_FC) -> bytes:
    body = bytes([ftype]) + payload
    return bytes([sync, len(body) + 1]) + body + bytes([crc8(body)])


# ----------------------------------------------------------------- parser
class CrsfParser:
    """Stream parser: feed() arbitrary byte chunks, get back (type, payload) tuples.
    Resynchronises after garbage or CRC errors without losing following frames."""

    def __init__(self):
        self.buf = bytearray()
        self.good = 0
        self.crc_errors = 0
        self.bytes_in = 0

    def feed(self, data: bytes):
        self.bytes_in += len(data)
        self.buf.extend(data)
        out = []
        i = 0
        buf = self.buf
        n = len(buf)
        while i < n:
            if buf[i] not in SYNC_BYTES:
                i += 1
                continue
            if i + 1 >= n:
                break
            ln = buf[i + 1]
            if ln < 2 or ln > MAX_FRAME - 2:
                i += 1
                continue
            end = i + 2 + ln
            if end > n:
                break                       # wait for more bytes
            body = bytes(buf[i + 2:end - 1])
            if crc8(body) == buf[end - 1]:
                out.append((body[0], body[1:]))
                self.good += 1
                i = end
            else:
                self.crc_errors += 1
                i += 1                      # resync from next byte
        del buf[:i]
        if len(buf) > 4096:                 # never grow unbounded on noise
            del buf[:-MAX_FRAME]
        return out


# ----------------------------------------------------------------- messages
@dataclass
class Fast:
    seq: int
    t_ms: int
    state: int
    flags: int
    alt_m: float
    vel_ms: float
    acc_g: tuple
    gyro_dps: tuple
    pressure_pa: int
    tilt_deg: float
    vbat_v: float
    vacc_g: float
    quat: tuple

    @property
    def state_name(self):
        return STATES[self.state] if self.state < len(STATES) else f"?{self.state}"


@dataclass
class Status:
    seq: int
    t_ms: int
    lat: float
    lon: float
    gps_alt_m: float
    gspeed_ms: float
    heading_deg: float
    sats: int
    fix_type: int
    hdop: float
    max_alt_m: float
    max_vel_ms: float
    max_acc_g: float
    baro_temp_c: float
    current_a: float
    used_mah: int
    flash_pct: int
    rssi_dbm: int
    lq: int
    reset_reason: int
    error_count: int
    pad_dist_m: int
    pad_bearing_deg: int
    gps_unix: int
    apogee_time_s: float
    flight_time_s: float


@dataclass
class Event:
    seq: int
    t_ms: int
    severity: int
    code: int
    value: int
    text: str

    @property
    def code_name(self):
        return EVENT_CODES.get(self.code, str(self.code))


@dataclass
class Gps:
    lat: float
    lon: float
    speed_kmh: float
    heading_deg: float
    alt_m: float
    sats: int


@dataclass
class Battery:
    voltage: float
    current: float
    mah: int
    pct: int


@dataclass
class Attitude:
    pitch_deg: float
    roll_deg: float
    yaw_deg: float


@dataclass
class FlightMode:
    text: str


@dataclass
class Vario:
    vs_ms: float


@dataclass
class BaroAlt:
    alt_m: float


@dataclass
class LinkStats:
    up_rssi1: int
    up_rssi2: int
    up_lq: int
    up_snr: int
    antenna: int
    rf_mode: int
    up_power: int
    down_rssi: int
    down_lq: int
    down_snr: int


def decode(ftype: int, p: bytes):
    """Decode one CRSF frame (type, payload) into a message object, or None."""
    try:
        if ftype == T_CUSTOM and p:
            sub = p[0]
            if sub == SUB_FAST and len(p) >= FAST_SIZE:
                v = struct.unpack_from(FAST_FMT, p)
                return Fast(seq=v[1], t_ms=v[2], state=v[3], flags=v[4], alt_m=v[5] / 100,
                            vel_ms=v[6] / 10, acc_g=tuple(x / 1000 for x in v[7:10]),
                            gyro_dps=tuple(x / 10 for x in v[10:13]), pressure_pa=v[13],
                            tilt_deg=v[14] / 100, vbat_v=v[15] / 1000, vacc_g=v[16] / 1000,
                            quat=tuple(x / 10000 for x in v[17:21]))
            if sub == SUB_STATUS and len(p) >= STATUS_SIZE:
                v = struct.unpack_from(STATUS_FMT, p)
                return Status(seq=v[1], t_ms=v[2], lat=v[3] / 1e7, lon=v[4] / 1e7, gps_alt_m=v[5] / 10,
                              gspeed_ms=v[6] / 100, heading_deg=v[7] / 100, sats=v[8], fix_type=v[9],
                              hdop=v[10] / 10, max_alt_m=v[11] / 100, max_vel_ms=v[12] / 10,
                              max_acc_g=v[13] / 1000, baro_temp_c=v[14] / 100, current_a=v[15] / 100,
                              used_mah=v[16], flash_pct=v[17], rssi_dbm=v[18], lq=v[19],
                              reset_reason=v[20], error_count=v[21], pad_dist_m=v[22],
                              pad_bearing_deg=v[23], gps_unix=v[24], apogee_time_s=v[25] / 10,
                              flight_time_s=v[26] / 10)
            if sub == SUB_EVENT and len(p) >= 12:
                v = struct.unpack_from(EVENT_HDR_FMT, p)
                text = p[12:12 + 32].split(b"\0")[0].decode("ascii", "replace")
                return Event(seq=v[1], t_ms=v[2], severity=v[3], code=v[4], value=v[5], text=text)
            return None
        if ftype == T_GPS and len(p) >= 15:
            lat, lon, spd, hdg, alt, sats = struct.unpack(">iiHHHB", p[:15])
            return Gps(lat / 1e7, lon / 1e7, spd / 10, hdg / 100, alt - 1000, sats)
        if ftype == T_BATTERY and len(p) >= 8:
            v, c = struct.unpack(">HH", p[:4])
            mah = (p[4] << 16) | (p[5] << 8) | p[6]
            return Battery(v / 10, c / 10, mah, p[7])
        if ftype == T_ATTITUDE and len(p) >= 6:
            pi, ro, ya = struct.unpack(">hhh", p[:6])
            k = 57.29578 / 10000
            return Attitude(pi * k, ro * k, ya * k)
        if ftype == T_FLIGHT_MODE:
            return FlightMode(p.split(b"\0")[0].decode("ascii", "replace"))
        if ftype == T_VARIO and len(p) >= 2:
            return Vario(struct.unpack(">h", p[:2])[0] / 100)
        if ftype == T_BARO_ALT and len(p) >= 2:
            raw = struct.unpack(">H", p[:2])[0]
            alt = (raw & 0x7FFF) if raw & 0x8000 else raw / 10 - 1000
            return BaroAlt(alt)
        if ftype == T_LINK_STATS and len(p) >= 10:
            v = struct.unpack("<BBBbBBBBBb", p[:10])
            return LinkStats(*v)
    except struct.error:
        return None
    return None


# ----------------------------------------------------------------- commands
def build_command(cmd: int, arg: int = 0, key: int = 0, seq: int = 0) -> bytes:
    """CRSF MSP_WRITE frame carrying a rocket command (see rocket_proto.cpp)."""
    data = struct.pack("<BHiB", cmd, key, arg, seq & 0xFF)
    size = len(data)
    x = size ^ MSP_ROCKET_CMD
    for b in data:
        x ^= b
    payload = bytes([ADDR_FC, ADDR_RADIO, 0x30 | (seq & 0x0F), size, MSP_ROCKET_CMD]) + data + bytes([x])
    return build_frame(T_MSP_WRITE, payload)


def flags_text(flags: int) -> str:
    return " ".join(n for n, b in FLAG.items() if flags & b)
