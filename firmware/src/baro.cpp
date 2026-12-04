#include "baro.h"
#include "prs_board.h"
#include <Wire.h>
#include "boardcfg.h"

// Bus pins come from the board config.
static TwoWire* s_wire = nullptr;
static uint32_t s_sda = NC, s_scl = NC;
enum Kind : uint8_t { K_NONE, K_DPS310, K_BMP280 };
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
    uint8_t type = boardcfg::get().baroType;          // 0 auto, 1 DPS310 / SPL06, 2 BMP280
    if (type != 1 && (tryInitBmp(0x76) || tryInitBmp(0x77))) return true;
    if (type != 2 && (tryInit(0x76) || tryInit(0x77))) { s_kind = K_DPS310; return true; }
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

    if (s_kind == K_BMP280) {
        static uint32_t last = 0;
        if (now - last < 20000) return false;          // ~45 Hz output
        last = now;
        bool got = pollBmp(p, t);
        if (got) { s_lastSampleMs = millis(); s_consecErr = 0; }
        else if (++s_consecErr > 20) s_ok = false;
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
uint8_t productId() { uint8_t v = 0; if (s_wire) rregs(s_kind == K_BMP280 ? 0xD0 : 0x0D, &v, 1); return v; }
const char* typeName() { return s_kind == K_BMP280 ? "BMP280" : s_kind == K_DPS310 ? "DPS310" : "none"; }
uint32_t errors() { return s_err; }

}  // namespace baro
