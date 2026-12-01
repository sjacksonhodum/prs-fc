// Flash log record format: fixed 64-byte records, 4 per 256-byte page.
//
// Byte 0 is the record type, never 0xFF (0xFF = erased flash). The last two
// bytes are CRC16-CCITT over bytes 0..61. A power cut mid-write leaves at
// most one record with a bad CRC, which the reader skips.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include "bytes.h"

namespace logrec {

constexpr size_t REC_SIZE = 64;
constexpr uint8_t T_SAMPLE  = 0x01;
constexpr uint8_t T_EVENT   = 0x02;
constexpr uint8_t T_SESSION = 0x03;
constexpr uint8_t T_SYSTEM  = 0x04;   // 10 Hz in flight, 2 Hz on the pad, and on every change
constexpr uint8_t FW_VERSION = 1;

static inline uint16_t crc16(const uint8_t* d, size_t n) {
    uint16_t c = 0xFFFF;
    for (size_t i = 0; i < n; i++) {
        c ^= (uint16_t)d[i] << 8;
        for (int b = 0; b < 8; b++) c = (c & 0x8000) ? (uint16_t)((c << 1) ^ 0x1021) : (uint16_t)(c << 1);
    }
    return c;
}

struct Sample {
    uint32_t t_ms;
    uint8_t  state;
    uint16_t flags;
    int32_t  alt_cm;
    int16_t  vel_dms;
    uint32_t pressure_pa;
    int16_t  baro_temp_cdeg;
    int16_t  acc_mg[3];
    int16_t  gyro_ddps[3];
    int16_t  quat[4];
    int32_t  lat_e7;
    int32_t  lon_e7;
    int16_t  gps_alt_m;
    uint8_t  sats;
    uint16_t vbat_mv;
    int16_t  current_ca;
    uint16_t tilt_cdeg;
    uint8_t  fix_type;
    int8_t   rssi_dbm;
    uint8_t  lq;
};

// Slow-changing system state, logged alongside the 1 kHz samples.
struct System {
    uint32_t t_ms;
    uint8_t  rails;          // power board: bit (ch-1) = on
    uint8_t  io;             // bit0 recording, bit1 air unit linked (DVR), bit2 armed
    uint8_t  cpu_pct;
    int16_t  mcu_temp_cdeg;  // STM32 die temperature
    int16_t  imu_temp_cdeg;  // gyro/accel chip temperature
    uint16_t imu_hz;         // IMU samples fused per second
    uint32_t loop_hz;        // main loop passes per second
    uint8_t  errors;         // error counter
    int8_t   snr_db;         // radio link SNR
    uint8_t  flash_pct;      // log flash used
};

struct Event {
    uint32_t t_ms;
    uint8_t  code;
    uint8_t  severity;
    uint8_t  state;
    int32_t  value;
    char     text[41];
};

struct Session {
    uint32_t t_ms;
    uint8_t  fw_version;
    uint8_t  reset_reason;
    uint16_t boot_count;
    uint8_t  imu_type;
    uint8_t  baro_ok;
    uint32_t ground_pa;
    uint32_t record_index;      // index of this record in flash
    char     note[24];
};

// ---- encode: returns false if it didn't fit (programming error)
static inline void finish(uint8_t* r) {
    uint16_t c = crc16(r, REC_SIZE - 2);
    r[REC_SIZE - 2] = c & 0xFF;
    r[REC_SIZE - 1] = c >> 8;
}

static inline bool valid(const uint8_t* r) {
    if (r[0] == 0xFF || r[0] == 0x00) return false;
    uint16_t c = crc16(r, REC_SIZE - 2);
    return r[REC_SIZE - 2] == (c & 0xFF) && r[REC_SIZE - 1] == (c >> 8);
}

static inline void encodeSample(const Sample& s, uint8_t seq, uint8_t* r) {
    for (size_t i = 0; i < REC_SIZE; i++) r[i] = 0;
    ByteWriter w(r, REC_SIZE - 2);
    w.u8(T_SAMPLE); w.u8(seq);
    w.u32(s.t_ms); w.u8(s.state); w.u16(s.flags);
    w.i32(s.alt_cm); w.i16(s.vel_dms); w.u32(s.pressure_pa); w.i16(s.baro_temp_cdeg);
    for (int i = 0; i < 3; i++) w.i16(s.acc_mg[i]);
    for (int i = 0; i < 3; i++) w.i16(s.gyro_ddps[i]);
    for (int i = 0; i < 4; i++) w.i16(s.quat[i]);
    w.i32(s.lat_e7); w.i32(s.lon_e7); w.i16(s.gps_alt_m); w.u8(s.sats);
    w.u16(s.vbat_mv); w.i16(s.current_ca); w.u16(s.tilt_cdeg);
    w.u8(s.fix_type); w.i8(s.rssi_dbm); w.u8(s.lq);
    finish(r);
}

static inline void decodeSample(const uint8_t* r, Sample& s) {
    ByteReader rd(r + 2, REC_SIZE - 4);
    s.t_ms = rd.u32(); s.state = rd.u8(); s.flags = rd.u16();
    s.alt_cm = rd.i32(); s.vel_dms = rd.i16(); s.pressure_pa = rd.u32(); s.baro_temp_cdeg = rd.i16();
    for (int i = 0; i < 3; i++) s.acc_mg[i] = rd.i16();
    for (int i = 0; i < 3; i++) s.gyro_ddps[i] = rd.i16();
    for (int i = 0; i < 4; i++) s.quat[i] = rd.i16();
    s.lat_e7 = rd.i32(); s.lon_e7 = rd.i32(); s.gps_alt_m = rd.i16(); s.sats = rd.u8();
    s.vbat_mv = rd.u16(); s.current_ca = rd.i16(); s.tilt_cdeg = rd.u16();
    s.fix_type = rd.u8(); s.rssi_dbm = rd.i8(); s.lq = rd.u8();
}

static inline void encodeEvent(const Event& e, uint8_t seq, uint8_t* r) {
    for (size_t i = 0; i < REC_SIZE; i++) r[i] = 0;
    ByteWriter w(r, REC_SIZE - 2);
    w.u8(T_EVENT); w.u8(seq);
    w.u32(e.t_ms); w.u8(e.code); w.u8(e.severity); w.u8(e.state); w.i32(e.value);
    w.str(e.text, 40);
    finish(r);
}

static inline void decodeEvent(const uint8_t* r, Event& e) {
    ByteReader rd(r + 2, REC_SIZE - 4);
    e.t_ms = rd.u32(); e.code = rd.u8(); e.severity = rd.u8(); e.state = rd.u8(); e.value = rd.i32();
    for (int i = 0; i < 40; i++) e.text[i] = (char)r[13 + i];
    e.text[40] = 0;
}

static inline void encodeSession(const Session& s, uint8_t seq, uint8_t* r) {
    for (size_t i = 0; i < REC_SIZE; i++) r[i] = 0;
    ByteWriter w(r, REC_SIZE - 2);
    w.u8(T_SESSION); w.u8(seq);
    w.u32(s.t_ms); w.u8(s.fw_version); w.u8(s.reset_reason); w.u16(s.boot_count);
    w.u8(s.imu_type); w.u8(s.baro_ok); w.u32(s.ground_pa); w.u32(s.record_index);
    w.str(s.note, 24);
    finish(r);
}

static inline void decodeSession(const uint8_t* r, Session& s) {
    ByteReader rd(r + 2, REC_SIZE - 4);
    s.t_ms = rd.u32(); s.fw_version = rd.u8(); s.reset_reason = rd.u8(); s.boot_count = rd.u16();
    s.imu_type = rd.u8(); s.baro_ok = rd.u8(); s.ground_pa = rd.u32(); s.record_index = rd.u32();
    for (int i = 0; i < 24; i++) s.note[i] = (char)r[20 + i];
    s.note[23] = 0;
}

static inline void encodeSystem(const System& s, uint8_t seq, uint8_t* r) {
    for (size_t i = 0; i < REC_SIZE; i++) r[i] = 0;
    ByteWriter w(r, REC_SIZE - 2);
    w.u8(T_SYSTEM); w.u8(seq);
    w.u32(s.t_ms); w.u8(s.rails); w.u8(s.io); w.u8(s.cpu_pct);
    w.i16(s.mcu_temp_cdeg); w.i16(s.imu_temp_cdeg); w.u16(s.imu_hz); w.u32(s.loop_hz);
    w.u8(s.errors); w.i8(s.snr_db); w.u8(s.flash_pct);
    finish(r);
}

static inline void decodeSystem(const uint8_t* r, System& s) {
    ByteReader rd(r + 2, REC_SIZE - 4);
    s.t_ms = rd.u32(); s.rails = rd.u8(); s.io = rd.u8(); s.cpu_pct = rd.u8();
    s.mcu_temp_cdeg = rd.i16(); s.imu_temp_cdeg = rd.i16(); s.imu_hz = rd.u16(); s.loop_hz = rd.u32();
    s.errors = rd.u8(); s.snr_db = rd.i8(); s.flash_pct = rd.u8();
}

}  // namespace logrec
