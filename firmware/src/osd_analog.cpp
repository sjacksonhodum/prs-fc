#include "osd_analog.h"
#include "boardcfg.h"
#include "osd_layout.h"
#include "system.h"
#include <SPI.h>

namespace {
// MAX7456 / AT7456E registers (write address; read = | 0x80)
constexpr uint8_t VM0 = 0x00, VM1 = 0x01, DMM = 0x04, DMAH = 0x05, DMAL = 0x06, DMDI = 0x07;
constexpr uint8_t CMM = 0x08, CMAH = 0x09, CMAL = 0x0A, CMDI = 0x0B;
constexpr uint8_t STAT = 0xA0, OSDBL_R = 0xEC, OSDBL_W = 0x6C;
constexpr uint8_t VM0_PAL = 0x40, VM0_OSD_ON = 0x08, VM0_RESET = 0x02;
// Bus and chip select come from the board config (begin()).
uint32_t CS = NC;
SPIClass* s_spi = nullptr;
const SPISettings SPI_CFG(8000000, MSBFIRST, SPI_MODE0);

bool s_present = false, s_pal = true, s_enabled = true, s_signal = false;
uint8_t s_system = 0;                // 0 auto, 1 PAL, 2 NTSC
char s_shadow[16][30];               // what the chip shows
uint32_t s_lastStatMs = 0;

void wr(uint8_t reg, uint8_t v) {
  if (!s_spi) return;
  s_spi->beginTransaction(SPI_CFG);
  digitalWrite(CS, LOW);
  s_spi->transfer(reg);
  s_spi->transfer(v);
  digitalWrite(CS, HIGH);
  s_spi->endTransaction();
}

uint8_t rd(uint8_t reg) {
  if (!s_spi) return 0;
  s_spi->beginTransaction(SPI_CFG);
  digitalWrite(CS, LOW);
  s_spi->transfer(reg | 0x80);
  uint8_t v = s_spi->transfer(0xFF);
  digitalWrite(CS, HIGH);
  s_spi->endTransaction();
  return v;
}

uint8_t vm0() { return (s_pal ? VM0_PAL : 0) | (s_enabled ? VM0_OSD_ON : 0); }

void clearAll() {
  wr(DMM, rd(DMM | 0x80) | 0x04);    // clear display memory (takes ~20 us)
  delayMicroseconds(50);
  memset(s_shadow, ' ', sizeof s_shadow);
}

// Camera standard from STAT (bit0 PAL, bit1 NTSC, bit2 loss of sync)
void checkStandard() {
  uint8_t st = rd(STAT);
  s_signal = !(st & 0x04) && (st & 0x03);
  bool want = s_pal;
  if (s_system == 1) want = true;
  else if (s_system == 2) want = false;
  else if (st & 0x01) want = true;
  else if (st & 0x02) want = false;
  if (want != s_pal) {
    s_pal = want;
    wr(VM0, vm0());
    clearAll();
  }
}
}  // namespace

namespace osd_analog {

bool begin(uint8_t system) {
  s_system = system;
  const auto& b = boardcfg::get();
  if (b.osdCs == boardcfg::NONE) return false;
  if (!s_spi) s_spi = new SPIClass(boardcfg::pin(b.osdMosi), boardcfg::pin(b.osdMiso), boardcfg::pin(b.osdSck));
  CS = boardcfg::pin(b.osdCs);
  pinMode(CS, OUTPUT);
  digitalWrite(CS, HIGH);
  s_spi->begin();
  wr(VM0, VM0_RESET);                // soft reset, ~100 us
  delay(1);
  // A present chip clears the reset bit and reads back what we write.
  wr(VM1, 0x47);
  s_present = rd(VM1) == 0x47 && (rd(VM0) & VM0_RESET) == 0;
  if (!s_present) return false;
  wr(OSDBL_W, rd(OSDBL_R) & 0xEF);   // automatic black level, as Betaflight does
  s_pal = system != 2;
  checkStandard();
  wr(VM0, vm0());
  clearAll();
  return true;
}

bool present() { return s_present; }
bool pal() { return s_pal; }
int rows() { return s_pal ? 16 : 13; }
bool signal() { return s_signal; }

void setEnabled(bool on) {
  s_enabled = on;
  if (s_present) wr(VM0, vm0());
}

void update(const OsdCanvas& c) {
  if (!s_present) return;
  uint32_t now = millis();
  if (now - s_lastStatMs > 1000) { s_lastStatMs = now; checkStandard(); }
  int nr = rows() < c.rows() ? rows() : c.rows();
  wr(DMM, 0x00);                     // 16-bit mode, no auto-increment: address + char per write
  for (int r = 0; r < nr; r++) {
    const char* row = c.row(r);
    for (int col = 0; col < COLS; col++) {
      char ch = row[col] ? row[col] : ' ';
      if (col >= c.cols()) ch = ' ';
      if (s_shadow[r][col] == ch) continue;
      uint16_t a = r * COLS + col;
      wr(DMAH, (a >> 8) & 0x01);
      wr(DMAL, a & 0xFF);
      wr(DMDI, (uint8_t)ch);
      s_shadow[r][col] = ch;
    }
  }
}

bool writeChar(uint8_t code, const uint8_t* d) {
  if (!s_present) return false;
  wr(VM0, vm0() & ~VM0_OSD_ON);      // NVM writes need the overlay off
  wr(CMAH, code);
  for (uint8_t i = 0; i < 54; i++) { wr(CMAL, i); wr(CMDI, d[i]); }
  wr(CMM, 0xA0);                     // copy shadow RAM to NVM
  uint32_t t0 = millis();
  bool ok = false;
  while (millis() - t0 < 50) {       // ~12 ms per character
    if (!(rd(STAT) & 0x20)) { ok = true; break; }
    sys::watchdogKick();
  }
  wr(VM0, vm0());
  memset(s_shadow, 0, sizeof s_shadow);   // force a full redraw
  return ok;
}

void report(Print& out) {
  if (!s_present) { out.printf("analog OSD chip: not detected\r\n"); return; }
  uint8_t st = rd(STAT);
  out.printf("analog OSD chip: AT7456E OK  %s %dx%d  camera %s (STAT %02X)\r\n", s_pal ? "PAL" : "NTSC", COLS, rows(),
             (st & 0x04) ? "NO SIGNAL" : (st & 0x01) ? "PAL" : (st & 0x02) ? "NTSC" : "?", st);
}

}  // namespace osd_analog
