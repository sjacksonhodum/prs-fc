// Barometer drivers against simulated chips: detection order, and the
// compensation maths checked with the datasheets' worked examples.
//   make -C firmware/test/host sensors
#include <Arduino.h>
#include <Wire.h>
#include <map>
#include "baro.h"
#include "boardcfg.h"

FakeI2cDevice* g_i2c[128];
static uint32_t s_now = 0;
uint32_t millis() { return s_now; }
uint32_t micros() { return s_now * 1000; }
namespace sys { void watchdogKick() {} }
namespace store {
size_t load(uint32_t, void*, size_t) { return 0; }
bool save(uint32_t, const void*, size_t) { return true; }
}

static int s_fail = 0, s_pass = 0;
#define CHECK(c, ...) do { if (c) s_pass++; else { s_fail++; printf("FAIL %s:%d ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)
#define NEAR(a, b, tol, what) CHECK(fabs((a) - (b)) <= (tol), "%s: %.3f, expected %.3f", what, (double)(a), (double)(b))

// A chip with a plain register file and auto-incrementing reads.
struct RegChip : FakeI2cDevice {
  std::map<uint8_t, uint8_t> r;
  uint8_t ptr = 0;
  void onWrite(const std::vector<uint8_t>& b) override {
    if (b.empty()) return;
    ptr = b[0];
    for (size_t i = 1; i < b.size(); i++) r[(uint8_t)(b[0] + i - 1)] = b[i];
    if (b.size() >= 2) written(b[0], b[1]);
  }
  std::vector<uint8_t> onRead(size_t n) override {
    std::vector<uint8_t> o;
    for (size_t i = 0; i < n; i++) o.push_back(r.count((uint8_t)(ptr + i)) ? r[(uint8_t)(ptr + i)] : 0);
    return o;
  }
  virtual void written(uint8_t, uint8_t) {}
  void le16(uint8_t at, uint16_t v) { r[at] = v & 0xFF; r[at + 1] = v >> 8; }
};

// MS5611: command based, values from the datasheet's example.
struct Ms5611 : FakeI2cDevice {
  uint16_t prom[8] = {0, 40127, 36924, 23317, 23282, 33464, 28312, 0};
  uint32_t d1 = 9085466, d2 = 8569150, adc = 0;
  uint8_t cmd = 0;
  Ms5611() {
    // CRC4 (AN520) in the low nibble of word 7
    uint16_t n[8]; memcpy(n, prom, sizeof n); n[7] = 0;
    uint16_t rem = 0;
    for (int c = 0; c < 16; c++) {
      rem ^= (c & 1) ? (n[c >> 1] & 0xFF) : (n[c >> 1] >> 8);
      for (int b = 8; b > 0; b--) rem = (rem & 0x8000) ? (rem << 1) ^ 0x3000 : (rem << 1);
    }
    prom[7] = (rem >> 12) & 0x0F;
  }
  void onWrite(const std::vector<uint8_t>& b) override {
    cmd = b[0];
    if (cmd == 0x48) adc = d1;
    else if (cmd == 0x58) adc = d2;
  }
  std::vector<uint8_t> onRead(size_t n) override {
    if (cmd >= 0xA0 && cmd <= 0xAE) { uint16_t w = prom[(cmd - 0xA0) / 2]; return {(uint8_t)(w >> 8), (uint8_t)w}; }
    if (cmd == 0x00) { uint32_t v = adc; adc = 0; return {(uint8_t)(v >> 16), (uint8_t)(v >> 8), (uint8_t)v}; }
    return std::vector<uint8_t>(n, 0);
  }
};

static void clearBus() { for (auto& d : g_i2c) d = nullptr; }
static bool pollFor(float& p, float& t, int maxMs = 200) {
  for (int i = 0; i < maxMs; i++) { s_now += 1; if (baro::poll(p, t)) return true; }
  return false;
}

int main() {
  boardcfg::begin();
  float p, t;

  { // BMP280: Bosch datasheet 3.12 example (float: 25.08 C, 100653.27 Pa)
    clearBus();
    RegChip c; g_i2c[0x76] = &c;
    c.r[0xD0] = 0x58;
    c.le16(0x88, 27504); c.le16(0x8A, 26435); c.le16(0x8C, (uint16_t)-1000);
    c.le16(0x8E, 36477); c.le16(0x90, (uint16_t)-10685); c.le16(0x92, 3024); c.le16(0x94, 2855);
    c.le16(0x96, 140); c.le16(0x98, (uint16_t)-7); c.le16(0x9A, 15500); c.le16(0x9C, (uint16_t)-14600); c.le16(0x9E, 6000);
    uint32_t aP = 415148, aT = 519888;
    c.r[0xF7] = aP >> 12; c.r[0xF8] = (aP >> 4) & 0xFF; c.r[0xF9] = (aP & 0xF) << 4;
    c.r[0xFA] = aT >> 12; c.r[0xFB] = (aT >> 4) & 0xFF; c.r[0xFC] = (aT & 0xF) << 4;
    CHECK(baro::begin(), "BMP280 found");
    CHECK(!strcmp(baro::typeName(), "BMP280"), "type %s", baro::typeName());
    CHECK(pollFor(p, t), "BMP280 sample");
    NEAR(t, 25.08f, 0.01f, "BMP280 temperature");
    NEAR(p, 100653.27f, 1.0f, "BMP280 pressure");
  }

  { // MS5611: TE datasheet example (20.07 C, 100009 Pa); no ID register, found by CRC
    clearBus();
    Ms5611 m; g_i2c[0x77] = &m;
    CHECK(baro::begin(), "MS5611 found");
    CHECK(!strcmp(baro::typeName(), "MS5611"), "type %s", baro::typeName());
    CHECK(pollFor(p, t), "MS5611 sample");
    NEAR(t, 20.07f, 0.01f, "MS5611 temperature");
    NEAR(p, 100009.0f, 2.0f, "MS5611 pressure");
    m.prom[3] ^= 1;                       // corrupt PROM: CRC fails, not detected
    CHECK(!baro::begin(), "MS5611 with a bad PROM CRC is ignored");
  }

  { // LPS22HB at 0x5C: 1013.25 hPa = 4150272 counts, 21.5 C
    clearBus();
    RegChip c; g_i2c[0x5C] = &c;
    c.r[0x0F] = 0xB1; c.r[0x27] = 0x03;
    uint32_t raw = 4150272;
    c.r[0x28] = raw & 0xFF; c.r[0x29] = (raw >> 8) & 0xFF; c.r[0x2A] = raw >> 16;
    c.le16(0x2B, 2150);
    CHECK(baro::begin() && !strcmp(baro::typeName(), "LPS22HB"), "LPS22HB found (%s)", baro::typeName());
    CHECK(pollFor(p, t), "LPS22 sample");
    NEAR(p, 101325.0f, 0.5f, "LPS22 pressure");
    NEAR(t, 21.5f, 0.01f, "LPS22 temperature");
  }

  { // BMP581 at 0x47: compensated on chip (1/64 Pa, 1/65536 C)
    clearBus();
    struct Bmp5 : RegChip { void written(uint8_t reg, uint8_t v) override { if (reg == 0x7E && v == 0xB6) r[0x28] = 0x02; } } c;
    g_i2c[0x47] = &c;
    c.r[0x01] = 0x50;
    uint32_t rp = 101325 * 64; int32_t rt = (int32_t)(22.25 * 65536);
    c.r[0x1D] = rt & 0xFF; c.r[0x1E] = (rt >> 8) & 0xFF; c.r[0x1F] = (rt >> 16) & 0xFF;
    c.r[0x20] = rp & 0xFF; c.r[0x21] = (rp >> 8) & 0xFF; c.r[0x22] = rp >> 16;
    CHECK(baro::begin() && !strcmp(baro::typeName(), "BMP581"), "BMP581 found (%s)", baro::typeName());
    CHECK(pollFor(p, t), "BMP581 sample");
    NEAR(p, 101325.0f, 0.1f, "BMP581 pressure");
    NEAR(t, 22.25f, 0.01f, "BMP581 temperature");
    CHECK(!baro::poll(p, t), "the same BMP581 sample isn't reported twice");
  }

  { // BMP388: no worked example in the datasheet, so the expected values come
    // from Bosch's BMP3_SensorAPI (bmp3.c, floating point) run on the same
    // calibration bytes and raw sample.
    clearBus();
    RegChip c; g_i2c[0x77] = &c;
    c.r[0x00] = 0x50; c.r[0x03] = 0x60;
    const uint8_t nvm[21] = {0xA0, 0x6B, 0xBC, 0x48, 0xF9, 0xC2, 0x00, 0x63, 0xFB, 0x14, 0x00, 0x3B, 0x6A, 0x92, 0x75, 0x03, 0xFA, 0x0B, 0x4C, 0x0D, 0xC4};
    for (int i = 0; i < 21; i++) c.r[0x31 + i] = nvm[i];
    uint32_t uP = 7750000, uT = 8461312;
    c.r[0x04] = uP & 0xFF; c.r[0x05] = (uP >> 8) & 0xFF; c.r[0x06] = uP >> 16;
    c.r[0x07] = uT & 0xFF; c.r[0x08] = (uT >> 8) & 0xFF; c.r[0x09] = uT >> 16;
    CHECK(baro::begin() && !strcmp(baro::typeName(), "BMP388"), "BMP388 found (%s)", baro::typeName());
    CHECK(pollFor(p, t), "BMP388 sample");
    NEAR(p, 106671.26f, 2.0f, "BMP388 pressure (Bosch reference)");
    NEAR(t, 24.3671f, 0.01f, "BMP388 temperature (Bosch reference)");
  }

  { // A DPS310 must not be mistaken for a BMP3 (its register 0x00 is pressure data)
    clearBus();
    RegChip c; g_i2c[0x77] = &c;
    c.r[0x00] = 0x50; c.r[0x0D] = 0x10; c.r[0x08] = 0xC0;
    CHECK(baro::begin() && !strcmp(baro::typeName(), "DPS310"), "DPS310 wins over BMP3 (%s)", baro::typeName());
  }

  { // Nothing on the bus
    clearBus();
    CHECK(!baro::begin() && !strcmp(baro::typeName(), "none"), "no baro: %s", baro::typeName());
  }

  printf("%d sensor checks passed, %d failed\n", s_pass, s_fail);
  return s_fail ? 1 : 0;
}
