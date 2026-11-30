#include "rocket_proto.h"
#include "bytes.h"
#include "crsf.h"
#include <string.h>

namespace proto {

size_t encodeFast(const FastTelemetry& t, uint8_t* out, size_t cap) {
    ByteWriter w(out, cap);
    w.u8(SUB_FAST);
    w.u8(t.seq);
    w.u32(t.t_ms);
    w.u8(t.state);
    w.u16(t.flags);
    w.i32(t.alt_cm);
    w.i16(t.vel_dms);
    for (int i = 0; i < 3; i++) w.i16(t.acc_mg[i]);
    for (int i = 0; i < 3; i++) w.i16(t.gyro_ddps[i]);
    w.u32(t.pressure_pa);
    w.u16(t.tilt_cdeg);
    w.u16(t.vbat_mv);
    w.i16(t.vacc_mg);
    for (int i = 0; i < 4; i++) w.i16(t.quat[i]);
    return w.overflow() ? 0 : w.size();
}

bool decodeFast(const uint8_t* p, size_t n, FastTelemetry& t) {
    if (n < FAST_SIZE || p[0] != SUB_FAST) return false;
    ByteReader r(p + 1, n - 1);
    t.seq = r.u8();
    t.t_ms = r.u32();
    t.state = r.u8();
    t.flags = r.u16();
    t.alt_cm = r.i32();
    t.vel_dms = r.i16();
    for (int i = 0; i < 3; i++) t.acc_mg[i] = r.i16();
    for (int i = 0; i < 3; i++) t.gyro_ddps[i] = r.i16();
    t.pressure_pa = r.u32();
    t.tilt_cdeg = r.u16();
    t.vbat_mv = r.u16();
    t.vacc_mg = r.i16();
    for (int i = 0; i < 4; i++) t.quat[i] = r.i16();
    return !r.underflow();
}

size_t encodeStatus(const StatusTelemetry& t, uint8_t* out, size_t cap) {
    ByteWriter w(out, cap);
    w.u8(SUB_STATUS);
    w.u8(t.seq);
    w.u32(t.t_ms);
    w.i32(t.lat_e7);
    w.i32(t.lon_e7);
    w.i32(t.gps_alt_dm);
    w.u16(t.gspeed_cms);
    w.u16(t.heading_cdeg);
    w.u8(t.sats);
    w.u8(t.fix_type);
    w.u8(t.hdop_x10);
    w.i32(t.max_alt_cm);
    w.i16(t.max_vel_dms);
    w.u16(t.max_acc_mg);
    w.i16(t.baro_temp_cdeg);
    w.i16(t.current_ca);
    w.u16(t.used_mah);
    w.u8(t.flash_pct);
    w.i8(t.rssi_dbm);
    w.u8(t.lq);
    w.u8(t.reset_reason);
    w.u8(t.error_count);
    w.u16(t.pad_dist_m);
    w.u16(t.pad_bearing_deg);
    w.u32(t.gps_unix);
    w.u16(t.apogee_time_ds);
    w.u16(t.flight_time_ds);
    w.u8(t.io);
    return w.overflow() ? 0 : w.size();
}

bool decodeStatus(const uint8_t* p, size_t n, StatusTelemetry& t) {
    if (n < STATUS_SIZE_V1 || p[0] != SUB_STATUS) return false;
    ByteReader r(p + 1, n - 1);
    t.seq = r.u8();
    t.t_ms = r.u32();
    t.lat_e7 = r.i32();
    t.lon_e7 = r.i32();
    t.gps_alt_dm = r.i32();
    t.gspeed_cms = r.u16();
    t.heading_cdeg = r.u16();
    t.sats = r.u8();
    t.fix_type = r.u8();
    t.hdop_x10 = r.u8();
    t.max_alt_cm = r.i32();
    t.max_vel_dms = r.i16();
    t.max_acc_mg = r.u16();
    t.baro_temp_cdeg = r.i16();
    t.current_ca = r.i16();
    t.used_mah = r.u16();
    t.flash_pct = r.u8();
    t.rssi_dbm = r.i8();
    t.lq = r.u8();
    t.reset_reason = r.u8();
    t.error_count = r.u8();
    t.pad_dist_m = r.u16();
    t.pad_bearing_deg = r.u16();
    t.gps_unix = r.u32();
    t.apogee_time_ds = r.u16();
    t.flight_time_ds = r.u16();
    t.io = n >= STATUS_SIZE ? r.u8() : 0;
    return !r.underflow();
}

size_t encodeEvent(const EventMsg& e, uint8_t* out, size_t cap) {
    ByteWriter w(out, cap);
    w.u8(SUB_EVENT);
    w.u8(e.seq);
    w.u32(e.t_ms);
    w.u8(e.severity);
    w.u8(e.code);
    w.i32(e.value);
    size_t n = strnlen(e.text, EVENT_TEXT_LEN);
    w.bytes(e.text, n);          // variable length, no terminator needed
    return w.overflow() ? 0 : w.size();
}

bool decodeEvent(const uint8_t* p, size_t n, EventMsg& e) {
    if (n < 12 || p[0] != SUB_EVENT) return false;
    ByteReader r(p + 1, n - 1);
    e.seq = r.u8();
    e.t_ms = r.u32();
    e.severity = r.u8();
    e.code = r.u8();
    e.value = r.i32();
    size_t tl = n - 12;
    if (tl > EVENT_TEXT_LEN) tl = EVENT_TEXT_LEN;
    memcpy(e.text, p + 12, tl);
    e.text[tl] = 0;
    return !r.underflow();
}

size_t encodeRadio(const RadioStatus& t, uint8_t* out, size_t cap) {
    ByteWriter w(out, cap);
    w.u8(SUB_RADIO);
    w.u16(t.budget_bps);
    w.i8(t.gnd_rssi_dbm);
    w.i8(t.gnd_snr_db);
    w.u8(t.up_lq);
    w.u8(t.flags);
    return w.overflow() ? 0 : w.size();
}

bool decodeRadio(const uint8_t* p, size_t n, RadioStatus& t) {
    if (n < RADIO_SIZE || p[0] != SUB_RADIO) return false;
    ByteReader r(p + 1, n - 1);
    t.budget_bps = r.u16();
    t.gnd_rssi_dbm = r.i8();
    t.gnd_snr_db = r.i8();
    t.up_lq = r.u8();
    t.flags = r.u8();
    return !r.underflow();
}

// CRSF MSP_WRITE frame layout:
//   [0xC8][len][0x7C][dest=0xC8][orig=0xEA][status][size][cmd][data...][xor]
// status = 0x30 | (seq & 0x0F): MSP v1, start-of-message, single chunk.
size_t buildCommandFrame(const CommandMsg& c, uint8_t* out, size_t cap) {
    crsf::FrameBuilder b;
    b.beginExtended(crsf::T_MSP_WRITE, crsf::ADDR_FC, crsf::ADDR_RADIO);
    b.u8(0x30 | (c.seq & 0x0F));
    uint8_t data[8];
    ByteWriter w(data, sizeof(data));
    w.u8(c.cmd);
    w.u16(c.key);
    w.i32(c.arg);
    w.u8(c.seq);
    uint8_t size = (uint8_t)w.size();
    uint8_t x = size ^ MSP_ROCKET_CMD;
    b.u8(size);
    b.u8(MSP_ROCKET_CMD);
    for (uint8_t i = 0; i < size; i++) { b.u8(data[i]); x ^= data[i]; }
    b.u8(x);
    size_t n = b.finish();
    if (n == 0 || n > cap) return 0;
    memcpy(out, b.data(), n);
    return n;
}

bool parseCommandFrame(uint8_t type, const uint8_t* p, size_t n, CommandMsg& c) {
    if (type != crsf::T_MSP_WRITE && type != crsf::T_MSP_REQ) return false;
    // p: [dest][orig][status][size][cmd][data...][xor]
    if (n < 2 + 1 + 2 + 8 + 1) return false;
    if (p[0] != crsf::ADDR_FC && p[0] != crsf::ADDR_BROADCAST) return false;
    uint8_t status = p[2];
    if ((status & 0x10) == 0) return false;          // must be start of message
    uint8_t size = p[3];
    uint8_t cmd = p[4];
    if (cmd != MSP_ROCKET_CMD || size != 8) return false;
    if (n < (size_t)(5 + size + 1)) return false;
    uint8_t x = size ^ cmd;
    for (uint8_t i = 0; i < size; i++) x ^= p[5 + i];
    if (x != p[5 + size]) return false;
    ByteReader r(p + 5, size);
    c.cmd = r.u8();
    c.key = r.u16();
    c.arg = r.i32();
    c.seq = r.u8();
    return !r.underflow();
}

}  // namespace proto
