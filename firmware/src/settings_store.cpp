#include "settings_store.h"
#include "system.h"
#include "prs_board.h"
#include <Arduino.h>
#include <string.h>

namespace {
constexpr uint32_t BASE = SETTINGS_ADDR;
constexpr uint32_t SECTOR = SETTINGS_SECTOR;
constexpr uint32_t REC = 256;                  // 8 flash words of 32 bytes
constexpr uint32_t MAGIC = 0x31535250;         // "PRS1"

struct Record {                                // exactly REC bytes
  uint32_t magic;
  uint32_t kind;
  uint32_t seq;
  uint32_t len;
  uint8_t data[store::MAX_PAYLOAD];
  uint32_t crc;
  uint32_t pad[3];
};
static_assert(sizeof(Record) == REC, "record size");

uint32_t crc32(const uint8_t* p, size_t n) {
  uint32_t c = 0xFFFFFFFF;
  while (n--) {
    c ^= *p++;
    for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1)));
  }
  return ~c;
}

const Record* at(uint32_t i) { return (const Record*)(BASE + i * REC); }
bool valid(const Record* r) {
  return r->magic == MAGIC && r->len <= store::MAX_PAYLOAD && r->crc == crc32((const uint8_t*)r, offsetof(Record, crc));
}
bool erased(const Record* r) {
  const uint32_t* w = (const uint32_t*)r;
  for (uint32_t i = 0; i < REC / 4; i++) if (w[i] != 0xFFFFFFFF) return false;
  return true;
}
void invalidate() {
#if defined(__DCACHE_PRESENT) && (__DCACHE_PRESENT == 1U)
  if (SCB->CCR & SCB_CCR_DC_Msk) SCB_InvalidateDCache_by_Addr((uint32_t*)BASE, SECTOR);
#endif
}

#if defined(STM32H7xx)
bool eraseSector() {
  HAL_FLASH_Unlock();
  __HAL_FLASH_CLEAR_FLAG_BANK2(FLASH_FLAG_ALL_ERRORS_BANK2);   // clear bank 2 error flags
  FLASH->CR2 &= ~(FLASH_CR_PSIZE | FLASH_CR_SNB);
  FLASH->CR2 |= FLASH_CR_SER | FLASH_VOLTAGE_RANGE_3 | ((uint32_t)SETTINGS_SECTOR_NUM << FLASH_CR_SNB_Pos);
  FLASH->CR2 |= FLASH_CR_START;
  uint32_t t0 = millis();
  // Bank 2 erases while the program keeps running from bank 1: feed the watchdog.
  while (FLASH->SR2 & FLASH_SR_QW) {
    sys::watchdogKick();
    if (millis() - t0 > 5000) break;
  }
  FLASH->CR2 &= ~(FLASH_CR_SER | FLASH_CR_SNB);
  bool ok = !(FLASH->SR2 & (FLASH_SR_WRPERR | FLASH_SR_PGSERR | FLASH_SR_STRBERR | FLASH_SR_INCERR));
  HAL_FLASH_Lock();
  invalidate();
  return ok;
}

bool program(uint32_t addr, const Record& r) {
  static Record buf __attribute__((aligned(32)));
  buf = r;
  HAL_FLASH_Unlock();
  bool ok = true;
  for (uint32_t off = 0; off < REC && ok; off += 32) {
    ok = HAL_FLASH_Program(FLASH_TYPEPROGRAM_FLASHWORD, addr + off, (uint32_t)((uint8_t*)&buf + off)) == HAL_OK;
  }
  HAL_FLASH_Lock();
  invalidate();
  return ok;
}
#else
// F4 / F7: one flash bank, so the CPU stalls while the sector erases (up to
// a few seconds). The watchdog gets a long timeout for that moment.
bool eraseSector() {
  sys::watchdogStretch(true);
  HAL_FLASH_Unlock();
  FLASH_EraseInitTypeDef e = {};
  e.TypeErase = FLASH_TYPEERASE_SECTORS;
  e.Sector = SETTINGS_SECTOR_NUM;
  e.NbSectors = 1;
  e.VoltageRange = FLASH_VOLTAGE_RANGE_3;
  uint32_t bad = 0;
  bool ok = HAL_FLASHEx_Erase(&e, &bad) == HAL_OK;
  HAL_FLASH_Lock();
  sys::watchdogStretch(false);
  invalidate();
  return ok;
}

bool program(uint32_t addr, const Record& r) {
  const uint32_t* w = (const uint32_t*)&r;
  HAL_FLASH_Unlock();
  bool ok = true;
  for (uint32_t i = 0; i < REC / 4 && ok; i++) ok = HAL_FLASH_Program(FLASH_TYPEPROGRAM_WORD, addr + i * 4, w[i]) == HAL_OK;
  HAL_FLASH_Lock();
  invalidate();
  return ok;
}
#endif
}  // namespace

namespace store {

size_t load(uint32_t kind, void* out, size_t cap) {
  const Record* best = nullptr;
  for (uint32_t i = 0; i < SECTOR / REC; i++) {
    const Record* r = at(i);
    if (r->magic == 0xFFFFFFFF) break;         // records are written in order
    if (valid(r) && r->kind == kind && (!best || r->seq > best->seq)) best = r;
  }
  if (!best) return 0;
  size_t n = best->len < cap ? best->len : cap;
  memcpy(out, best->data, n);
  return n;
}

bool save(uint32_t kind, const void* data, size_t n) {
  if (n > MAX_PAYLOAD) return false;
  uint32_t seq = 0, slot = SECTOR / REC;
  for (uint32_t i = 0; i < SECTOR / REC; i++) {
    const Record* r = at(i);
    if (erased(r)) { slot = i; break; }
    if (valid(r) && r->seq >= seq) seq = r->seq + 1;
  }
  if (slot >= SECTOR / REC) {                  // full (or a torn write): start over
    if (!eraseSector()) return false;
    slot = 0;
  }
  Record r;
  memset(&r, 0xFF, sizeof r);
  r.magic = MAGIC;
  r.kind = kind;
  r.seq = seq;
  r.len = n;
  memset(r.data, 0, sizeof r.data);
  memcpy(r.data, data, n);
  r.crc = crc32((const uint8_t*)&r, offsetof(Record, crc));
  if (!program(BASE + slot * REC, r)) return false;
  return valid(at(slot));
}

}  // namespace store
