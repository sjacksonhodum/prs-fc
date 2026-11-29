#include "baro.h"
#include "board.h"
#include <Wire.h>

static TwoWire wire(BARO_SDA, BARO_SCL);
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
    wire.beginTransmission(s_addr);
    wire.write(r);
    wire.write(v);
    return wire.endTransmission() == 0;
}

static bool rregs(uint8_t r, uint8_t* buf, uint8_t n) {
    wire.beginTransmission(s_addr);
    wire.write(r);
    if (wire.endTransmission(false) != 0) return false;
    if (wire.requestFrom(s_addr, n) != n) return false;
    for (uint8_t i = 0; i < n; i++) buf[i] = wire.read();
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

    // Infineon errata: some parts report ~2x temperature until this
    // undocumented sequence is written.
// Infineon temperature errata workaround: measured to DOUBLE the thermal
// drift on this board, so it is off. Build with -DBARO_ERRATA to enable.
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
    wire.end();
    pinMode(BARO_SDA, INPUT_PULLUP);
    pinMode(BARO_SCL, OUTPUT_OPEN_DRAIN);
    for (int i = 0; i < 9; i++) {
        digitalWrite(BARO_SCL, LOW);  delayMicroseconds(5);
        digitalWrite(BARO_SCL, HIGH); delayMicroseconds(5);
        if (digitalRead(BARO_SDA)) break;
    }
    // STOP condition
    pinMode(BARO_SDA, OUTPUT_OPEN_DRAIN);
    digitalWrite(BARO_SDA, LOW);  delayMicroseconds(5);
    digitalWrite(BARO_SCL, HIGH); delayMicroseconds(5);
    digitalWrite(BARO_SDA, HIGH); delayMicroseconds(5);
    wire.begin();
    wire.setClock(400000);
    wire.setTimeout(5);
}

bool begin() {
    wire.begin();
    wire.setClock(400000);
    wire.setTimeout(5);
    s_ok = tryInit(0x76) || tryInit(0x77);
    if (!s_ok) {
        recoverBus();
        s_ok = tryInit(0x76) || tryInit(0x77);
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
uint8_t coefSrc() { uint8_t v = 0; rregs(0x28, &v, 1); return v; }
uint8_t productId() { uint8_t v = 0; rregs(0x0D, &v, 1); return v; }
uint32_t errors() { return s_err; }

}  // namespace baro
