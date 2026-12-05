#include "baro.h"
#include "prs_board.h"
#include <Wire.h>
#include "boardcfg.h"

// Bus pins come from the board config.
static TwoWire* s_wire = nullptr;
static uint32_t s_sda = NC, s_scl = NC;
enum Kind : uint8_t { K_NONE, K_DPS310, K_BMP280, K_BMP3, K_MS56, K_LPS22, K_BMP5 };
static const char* s_name = "none";
static Kind s_kind = K_NONE;
static uint8_t s_addr = 0x76;
static bool s_ok = false;
static uint32_t s_err = 0;
static uint32_t s_consecErr = 0;
static uint32_t s_lastPollUs = 0;
static uint32_t s_lastSampleMs = 0;

// calibration coefficients
static int32_t c0, c1, c00, c10, c01, c11, c20, c21, c30;
static float kP = 3670016.0f;   // x4 oversampling scale factor
static float kT = 524288.0f;    // x1
static float s_tRawSc = 0;      // last scaled raw temperature
static bool s_haveT = false;

static bool wreg(uint8_t r, uint8_t v) {
    s_wire->beginTransmission(s_addr);
    s_wire->write(r);
    s_wire->write(v);
    return s_wire->endTransmission() == 0;
}

static bool rregs(uint8_t r, uint8_t* buf, uint8_t n) {
    s_wire->beginTransmission(s_addr);
    s_wire->write(r);
    if (s_wire->endTransmission(false) != 0) return false;
    if (s_wire->requestFrom(s_addr, n) != n) return false;
    for (uint8_t i = 0; i < n; i++) buf[i] = s_wire->read();
    return true;
}

static int32_t twos(uint32_t v, int bits) {
    if (v & (1UL << (bits - 1))) return (int32_t)v - (int32_t)(1UL << bits);
    return (int32_t)v;
}

static bool readCoeffs() {
    uint8_t c[18];
    if (!rregs(0x10, c, 18)) return false;
    c0  = twos(((uint32_t)c[0] << 4) | (c[1] >> 4), 12);
    c1  = twos((((uint32_t)c[1] & 0x0F) << 8) | c[2], 12);
    c00 = twos(((uint32_t)c[3] << 12) | ((uint32_t)c[4] << 4) | (c[5] >> 4), 20);
    c10 = twos((((uint32_t)c[5] & 0x0F) << 16) | ((uint32_t)c[6] << 8) | c[7], 20);
    c01 = twos(((uint32_t)c[8] << 8) | c[9], 16);
    c11 = twos(((uint32_t)c[10] << 8) | c[11], 16);
    c20 = twos(((uint32_t)c[12] << 8) | c[13], 16);
    c21 = twos(((uint32_t)c[14] << 8) | c[15], 16);
    c30 = twos(((uint32_t)c[16] << 8) | c[17], 16);
    return true;
}

// BMP280 / BME280 calibration (Bosch datasheet, section 4.2.2)
static uint16_t bT1, bP1;
static int16_t bT2, bT3, bP2, bP3, bP4, bP5, bP6, bP7, bP8, bP9;

static bool tryInitBmp(uint8_t addr) {
    s_addr = addr;
    uint8_t id;
    if (!rregs(0xD0, &id, 1) || (id != 0x58 && id != 0x60 && id != 0x56 && id != 0x57)) return false;
    wreg(0xE0, 0xB6);                      // soft reset
    delay(5);
    uint8_t c[24];
    if (!rregs(0x88, c, 24)) return false;
    auto u16 = [&](int i) { return (uint16_t)(c[i] | (c[i + 1] << 8)); };
    bT1 = u16(0); bT2 = (int16_t)u16(2); bT3 = (int16_t)u16(4);
    bP1 = u16(6); bP2 = (int16_t)u16(8); bP3 = (int16_t)u16(10); bP4 = (int16_t)u16(12); bP5 = (int16_t)u16(14);
    bP6 = (int16_t)u16(16); bP7 = (int16_t)u16(18); bP8 = (int16_t)u16(20); bP9 = (int16_t)u16(22);
    if (!bT1 || !bP1) return false;
    wreg(0xF5, 0x08);                      // standby 0.5 ms, IIR filter x4
    wreg(0xF4, (1 << 5) | (4 << 2) | 3);   // temperature x1, pressure x8, normal mode (~45 Hz)
    s_kind = K_BMP280;
    return true;
}

static bool pollBmp(float& p, float& t) {
    uint8_t b[6];
    if (!rregs(0xF7, b, 6)) return false;
    int32_t adcP = ((int32_t)b[0] << 12) | ((int32_t)b[1] << 4) | (b[2] >> 4);
    int32_t adcT = ((int32_t)b[3] << 12) | ((int32_t)b[4] << 4) | (b[5] >> 4);
    if (adcP == 0x80000 || adcT == 0x80000) return false;   // not measured yet
    double v1 = (adcT / 16384.0 - bT1 / 1024.0) * bT2;
    double v2 = (adcT / 131072.0 - bT1 / 8192.0);
    v2 = v2 * v2 * bT3;
    double tFine = v1 + v2;
    t = (float)(tFine / 5120.0);
    v1 = tFine / 2.0 - 64000.0;
    v2 = v1 * v1 * bP6 / 32768.0;
    v2 = v2 + v1 * bP5 * 2.0;
    v2 = v2 / 4.0 + bP4 * 65536.0;
    v1 = (bP3 * v1 * v1 / 524288.0 + bP2 * v1) / 524288.0;
    v1 = (1.0 + v1 / 32768.0) * bP1;
    if (v1 == 0) return false;
    double pp = 1048576.0 - adcP;
    pp = (pp - v2 / 4096.0) * 6250.0 / v1;
    v1 = bP9 * pp * pp / 2147483648.0;
    v2 = pp * bP8 / 32768.0;
    p = (float)(pp + (v1 + v2 + bP7) / 16.0);
    return p > 1000 && p < 120000;
}

// ---------------------------------------------------------------- BMP388 / BMP390
// Datasheet section 9.2 (floating point compensation).
static float q1, q2, q3, r1, r2, r3, r4, r5, r6, r7, r8, r9, r10, r11;

static bool tryInitBmp3(uint8_t addr) {
    s_addr = addr;
    uint8_t id, err;
    if (!rregs(0x00, &id, 1) || (id != 0x50 && id != 0x60)) return false;
    if (!rregs(0x02, &err, 1) || (err & 0x07)) return false;     // ERR_REG: a real BMP3 reads 0 here
    wreg(0x7E, 0xB6);                      // soft reset
    delay(10);
    uint8_t c[21];
    if (!rregs(0x31, c, 21)) return false;
    auto u16 = [&](int i) { return (uint16_t)(c[i] | (c[i + 1] << 8)); };
    auto i16 = [&](int i) { return (int16_t)u16(i); };
    auto i8 = [&](int i) { return (int8_t)c[i]; };
    if (!u16(0)) return false;
    q1 = u16(0) * 256.0f;                  // par_t1 / 2^-8
    q2 = u16(2) / 1073741824.0f;           // / 2^30
    q3 = i8(4) / 281474976710656.0f;       // / 2^48
    r1 = (i16(5) - 16384) / 1048576.0f;    // (P1 - 2^14) / 2^20
    r2 = (i16(7) - 16384) / 536870912.0f;  // (P2 - 2^14) / 2^29
    r3 = i8(9) / 4294967296.0f;            // / 2^32
    r4 = i8(10) / 137438953472.0f;         // / 2^37
    r5 = u16(11) * 8.0f;                   // / 2^-3
    r6 = u16(13) / 64.0f;                  // / 2^6
    r7 = i8(15) / 256.0f;                  // / 2^8
    r8 = i8(16) / 32768.0f;                // / 2^15
    r9 = i16(17) / 281474976710656.0f;     // / 2^48
    r10 = i8(19) / 281474976710656.0f;     // / 2^48
    r11 = i8(20) / 36893488147419103232.0f;  // / 2^65
    wreg(0x1C, 0x03);                      // OSR: pressure x8, temperature x1
    wreg(0x1D, 0x02);                      // ODR: 50 Hz
    wreg(0x1F, 0x02);                      // IIR coefficient 3
    wreg(0x1B, 0x33);                      // PWR_CTRL: pressure + temperature, normal mode
    s_kind = K_BMP3;
    s_name = id == 0x60 ? "BMP390" : "BMP388";
    return true;
}

static bool pollBmp3(float& p, float& t) {
    uint8_t st, b[6];
    if (!rregs(0x03, &st, 1)) return false;
    if (!(st & 0x20)) return false;        // no new pressure yet
    if (!rregs(0x04, b, 6)) return false;
    float uP = (float)((uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16));
    float uT = (float)((uint32_t)b[3] | ((uint32_t)b[4] << 8) | ((uint32_t)b[5] << 16));
    float d1 = uT - q1;
    float tl = d1 * q2 + d1 * d1 * q3;
    t = tl;
    float o1 = r5 + r6 * tl + r7 * tl * tl + r8 * tl * tl * tl;
    float o2 = uP * (r1 + r2 * tl + r3 * tl * tl + r4 * tl * tl * tl);
    float o3 = uP * uP * (r9 + r10 * tl) + uP * uP * uP * r11;
    p = o1 + o2 + o3;
    return p > 1000 && p < 120000;
}

// ---------------------------------------------------------------- BMP581 / BMP585
// Compensated on the chip: pressure in 1/64 Pa, temperature in 1/65536 C.
static uint32_t s_bmp5Last = 0;

static bool tryInitBmp5(uint8_t addr) {
    s_addr = addr;
    uint8_t id;
    if (!rregs(0x01, &id, 1) || (id != 0x50 && id != 0x51)) return false;
    wreg(0x7E, 0xB6);                      // soft reset
    delay(5);
    uint8_t st = 0;
    rregs(0x28, &st, 1);                   // STATUS: NVM ready, no NVM error
    if ((st & 0x06) != 0x02) return false;
    wreg(0x36, 0x58);                      // OSR_CONFIG: pressure on, pressure x8, temperature x1
    wreg(0x37, 0x80 | (0x0F << 2) | 0x01); // ODR_CONFIG: deep standby off, 50 Hz, normal mode
    s_kind = K_BMP5;
    s_name = id == 0x51 ? "BMP585" : "BMP581";
    s_bmp5Last = 0;
    return true;
}

static bool pollBmp5(float& p, float& t) {
    uint8_t b[6];
    if (!rregs(0x1D, b, 6)) return false;
    uint32_t rp = (uint32_t)b[3] | ((uint32_t)b[4] << 8) | ((uint32_t)b[5] << 16);
    if (rp == s_bmp5Last) return false;    // same sample as last time
    s_bmp5Last = rp;
    int32_t rt = (int32_t)(((uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16)) << 8) >> 8;
    t = rt / 65536.0f;
    p = rp / 64.0f;
    return p > 1000 && p < 120000;
}

// ---------------------------------------------------------------- LPS22HB / LPS22HH
static bool tryInitLps22(uint8_t addr) {
    s_addr = addr;
    uint8_t id;
    if (!rregs(0x0F, &id, 1) || (id != 0xB1 && id != 0xB3)) return false;
    wreg(0x11, 0x04);                      // CTRL_REG2: software reset
    delay(5);
    wreg(0x10, 0x5A);                      // CTRL_REG1: 75 Hz (HB) / 100 Hz (HH), low-pass on, block data update
    s_kind = K_LPS22;
    s_name = id == 0xB3 ? "LPS22HH" : "LPS22HB";
    return true;
}

static bool pollLps22(float& p, float& t) {
    uint8_t st, b[5];
    if (!rregs(0x27, &st, 1) || !(st & 0x01)) return false;   // STATUS: new pressure
    if (!rregs(0x28, b, 5)) return false;
    int32_t rp = (int32_t)(((uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16)) << 8) >> 8;
    t = (int16_t)(b[3] | (b[4] << 8)) / 100.0f;
    p = rp / 40.96f;                       // 4096 counts per hPa
    return p > 1000 && p < 120000;
}

// ---------------------------------------------------------------- MS5611 / MS5607
// No ID register: found by a valid PROM CRC. Conversions take 9 ms at OSR 4096
// and run one after another from poll(): temperature, then 4 pressures.
static uint16_t s_prom[8];
static bool s_ms5607 = false;
static uint8_t s_msState = 0, s_msCount = 0;
static uint32_t s_msStart = 0, s_msD2 = 0;

static bool msCmd(uint8_t c) {
    s_wire->beginTransmission(s_addr);
    s_wire->write(c);
    return s_wire->endTransmission() == 0;
}
static bool msAdc(uint32_t& v) {
    uint8_t b[3];
    if (!rregs(0x00, b, 3)) return false;
    v = ((uint32_t)b[0] << 16) | ((uint32_t)b[1] << 8) | b[2];
    return v != 0;                         // 0: read too early or conversion lost
}
static uint8_t msCrc(uint16_t* n) {        // AN520
    uint16_t rem = 0, crc = n[7];
    n[7] &= 0xFF00;
    for (int c = 0; c < 16; c++) {
        rem ^= (c & 1) ? (n[c >> 1] & 0xFF) : (n[c >> 1] >> 8);
        for (int b = 8; b > 0; b--) rem = (rem & 0x8000) ? (rem << 1) ^ 0x3000 : (rem << 1);
    }
    n[7] = crc;
    return (rem >> 12) & 0x0F;
}
static float msPressure(uint32_t d1, uint32_t d2, bool is5607, float& tempC) {
    int64_t dT = (int64_t)d2 - ((int64_t)s_prom[5] << 8);
    int64_t temp = 2000 + ((dT * s_prom[6]) >> 23);
    int64_t off = is5607 ? ((int64_t)s_prom[2] << 17) + ((s_prom[4] * dT) >> 6) : ((int64_t)s_prom[2] << 16) + ((s_prom[4] * dT) >> 7);
    int64_t sens = is5607 ? ((int64_t)s_prom[1] << 16) + ((s_prom[3] * dT) >> 7) : ((int64_t)s_prom[1] << 15) + ((s_prom[3] * dT) >> 8);
    if (temp < 2000) {                     // second order, below 20 C
        int64_t t2 = (dT * dT) >> 31, d = temp - 2000;
        int64_t off2 = is5607 ? 61 * d * d / 16 : 5 * d * d / 2;
        int64_t sens2 = is5607 ? 2 * d * d : 5 * d * d / 4;
        if (temp < -1500) {           // below -15 C
            int64_t e = temp + 1500;
            off2 += (is5607 ? 15 : 7) * e * e;
            sens2 += is5607 ? 8 * e * e : 11 * e * e / 2;
        }
        temp -= t2; off -= off2; sens -= sens2;
    }
    tempC = temp / 100.0f;
    return (float)((((int64_t)d1 * sens) >> 21) - off) / 32768.0f;
}

static bool tryInitMs56(uint8_t addr) {
    s_addr = addr;
    if (!msCmd(0x1E)) return false;        // reset
    delay(4);
    uint16_t n[8];
    for (int i = 0; i < 8; i++) {
        uint8_t b[2];
        if (!rregs(0xA0 + 2 * i, b, 2)) return false;
        n[i] = (b[0] << 8) | b[1];
    }
    bool blank = true;
    for (int i = 1; i < 7; i++) if (n[i] && n[i] != 0xFFFF) blank = false;
    if (blank || msCrc(n) != (n[7] & 0x0F)) return false;
    memcpy(s_prom, n, sizeof n);
    // MS5611 or MS5607: same registers, different maths. Take one reading and
    // keep whichever gives a ground-level pressure.
    uint32_t d1, d2;
    msCmd(0x58); delay(10); if (!msAdc(d2)) return false;
    msCmd(0x48); delay(10); if (!msAdc(d1)) return false;
    float tc, p11 = msPressure(d1, d2, false, tc), p07 = msPressure(d1, d2, true, tc);
    s_ms5607 = !(p11 > 60000 && p11 < 110000) && (p07 > 60000 && p07 < 110000);
    s_kind = K_MS56;
    s_name = s_ms5607 ? "MS5607" : "MS5611";
    s_msState = 0;
    return true;
}

static bool pollMs56(float& p, float& t) {
    uint32_t now = millis();
    if (s_msState == 0) {                  // start a temperature conversion
        if (!msCmd(0x58)) return false;
        s_msStart = now; s_msState = 1;
        return false;
    }
    if (now - s_msStart < 10) return false;
    uint32_t v;
    if (!msAdc(v)) { s_msState = 0; return false; }
    if (s_msState == 1) {
        s_msD2 = v;
        msCmd(0x48); s_msStart = now; s_msState = 2; s_msCount = 0;
        return false;
    }
    p = msPressure(v, s_msD2, s_ms5607, t);
    if (++s_msCount >= 4) s_msState = 0;   // fresh temperature every 4 pressures (~22 Hz pressure)
    else { msCmd(0x48); s_msStart = now; }
    return p > 1000 && p < 120000;
}

static bool tryInit(uint8_t addr) {
    s_addr = addr;
    uint8_t id;
    if (!rregs(0x0D, &id, 1) || (id & 0xF0) != 0x10) return false;
    wreg(0x0C, 0x09);                      // soft reset
    delay(40);
    // wait for coefficients + sensor ready
    uint8_t meas = 0;
    for (int i = 0; i < 50; i++) {
        if (rregs(0x08, &meas, 1) && (meas & 0xC0) == 0xC0) break;
        delay(5);
    }
    if ((meas & 0xC0) != 0xC0) return false;
    if (!readCoeffs()) return false;

    // Infineon temperature errata workaround. It doubled the thermal drift on
    // this board, so it is off; build with -DBARO_ERRATA to enable.
#ifdef BARO_ERRATA
    wreg(0x0E, 0xA5); wreg(0x0F, 0x96); wreg(0x62, 0x02); wreg(0x0E, 0x00); wreg(0x0F, 0x00);
#endif

    uint8_t src = 0;
    rregs(0x28, &src, 1);                  // COEF_SRCE: which temp sensor the coeffs use
    uint8_t tmpExt = src & 0x80;
    bool ok = true;
    ok &= wreg(0x06, (6 << 4) | 2);        // PRS_CFG: 64 Hz, x4 oversampling
    ok &= wreg(0x07, tmpExt | (4 << 4) | 0); // TMP_CFG: 16 Hz, x1
    ok &= wreg(0x09, 0x00);                // CFG_REG: no shifts (OSR <= 8)
    ok &= wreg(0x08, 0x07);                // MEAS_CFG: continuous P + T
    kP = 3670016.0f;
    kT = 524288.0f;
    s_haveT = false;
    return ok;
}

namespace baro {

void recoverBus() {
    // Clock out a slave that is holding SDA low (e.g. reset mid-transfer).
    if (!s_wire) return;
    s_wire->end();
    pinMode(s_sda, INPUT_PULLUP);
    pinMode(s_scl, OUTPUT_OPEN_DRAIN);
    for (int i = 0; i < 9; i++) {
        digitalWrite(s_scl, LOW);  delayMicroseconds(5);
        digitalWrite(s_scl, HIGH); delayMicroseconds(5);
        if (digitalRead(s_sda)) break;
    }
    // STOP condition
    pinMode(s_sda, OUTPUT_OPEN_DRAIN);
    digitalWrite(s_sda, LOW);  delayMicroseconds(5);
    digitalWrite(s_scl, HIGH); delayMicroseconds(5);
    digitalWrite(s_sda, HIGH); delayMicroseconds(5);
    s_wire->begin();
    s_wire->setClock(400000);
    s_wire->setTimeout(5);
}

static bool tryAll() {
    // boardcfg::BARO_NAMES: 0 auto, 1 DPS310 / SPL06, 2 BMP280, 3 BMP388, 4 MS5611, 5 LPS22, 6 BMP581
    uint8_t type = boardcfg::get().baroType;
    auto want = [&](uint8_t t) { return type == 0 || type == t; };
    s_kind = K_NONE;
    s_name = "none";
    if (want(2) && (tryInitBmp(0x76) || tryInitBmp(0x77))) { s_name = "BMP280"; return true; }
    if (want(1) && (tryInit(0x76) || tryInit(0x77))) { s_kind = K_DPS310; s_name = "DPS310"; return true; }
    if (want(3) && (tryInitBmp3(0x76) || tryInitBmp3(0x77))) return true;
    if (want(6) && (tryInitBmp5(0x46) || tryInitBmp5(0x47))) return true;
    if (want(5) && (tryInitLps22(0x5C) || tryInitLps22(0x5D))) return true;
    if (want(4) && (tryInitMs56(0x77) || tryInitMs56(0x76))) return true;   // last: it has no ID register
    return false;
}

bool begin() {
    if (!s_wire) {
        const auto& b = boardcfg::get();
        if (b.baroSda == boardcfg::NONE) return false;
        s_sda = boardcfg::pin(b.baroSda);
        s_scl = boardcfg::pin(b.baroScl);
        s_wire = new TwoWire(s_sda, s_scl);
    }
    s_wire->begin();
    s_wire->setClock(400000);
    s_wire->setTimeout(5);
    s_ok = tryAll();
    if (!s_ok) {
        recoverBus();
        s_ok = tryAll();
    }
    s_consecErr = 0;
    s_lastSampleMs = millis();
    return s_ok;
}

bool poll(float& p, float& t) {
    if (!s_ok) return false;
    uint32_t now = micros();
    if (now - s_lastPollUs < 4000) return false;      // poll at <= 250 Hz
    s_lastPollUs = now;

    if (s_kind != K_DPS310) {
        static uint32_t last = 0;
        // BMP280 runs at ~45 Hz and has no ready flag: read every 20 ms. The
        // others say when a sample is new, so check them every 4 ms.
        if (s_kind == K_BMP280 && now - last < 20000) return false;
        last = now;
        bool got = s_kind == K_BMP280 ? pollBmp(p, t) : s_kind == K_BMP3 ? pollBmp3(p, t) : s_kind == K_BMP5 ? pollBmp5(p, t)
                 : s_kind == K_LPS22 ? pollLps22(p, t) : pollMs56(p, t);
        if (got) { s_lastSampleMs = millis(); s_consecErr = 0; }
        if (millis() - s_lastSampleMs > 500) { s_ok = false; s_err++; }
        return got;
    }

    uint8_t meas;
    if (!rregs(0x08, &meas, 1)) {
        s_err++;
        if (++s_consecErr > 20) s_ok = false;          // caller will re-init
        return false;
    }
    s_consecErr = 0;
    bool got = false;
    if (meas & 0x20) {                                  // TMP_RDY
        uint8_t b[3];
        if (rregs(0x03, b, 3)) {
            int32_t raw = twos(((uint32_t)b[0] << 16) | ((uint32_t)b[1] << 8) | b[2], 24);
            s_tRawSc = raw / kT;
            s_haveT = true;
        }
    }
    if ((meas & 0x10) && s_haveT) {                     // PRS_RDY
        uint8_t b[3];
        if (rregs(0x00, b, 3)) {
            int32_t raw = twos(((uint32_t)b[0] << 16) | ((uint32_t)b[1] << 8) | b[2], 24);
            float ps = raw / kP;
            float ts = s_tRawSc;
            p = c00 + ps * (c10 + ps * (c20 + ps * c30)) + ts * c01 + ts * ps * (c11 + ps * c21);
            t = c0 * 0.5f + c1 * ts;
            got = (p > 1000 && p < 120000);
            if (got) s_lastSampleMs = millis();
        }
    }
    // Sensor stopped producing data (e.g. brown-out reset itself into idle)
    if (millis() - s_lastSampleMs > 500) { s_ok = false; s_err++; }
    return got;
}

bool healthy() { return s_ok; }
uint8_t coefSrc() { uint8_t v = 0; if (s_wire) rregs(0x28, &v, 1); return v; }
uint8_t productId() {
    uint8_t v = 0, reg = s_kind == K_BMP280 ? 0xD0 : s_kind == K_BMP3 ? 0x00 : s_kind == K_BMP5 ? 0x01 : s_kind == K_LPS22 ? 0x0F : 0x0D;
    if (s_wire && s_kind != K_MS56) rregs(reg, &v, 1);
    return v;
}
const char* typeName() { return s_name; }
uint32_t errors() { return s_err; }

}  // namespace baro
