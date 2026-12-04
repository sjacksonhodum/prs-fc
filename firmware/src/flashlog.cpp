#include "flashlog.h"
#include "prs_board.h"
#include "system.h"
#include <SPI.h>

#include "boardcfg.h"
// Bus and chip select come from the board config (begin()).
static SPIClass* s_spi = nullptr;
static uint32_t s_cs = NC;
static const SPISettings FLASH_SPI_SET(20000000, MSBFIRST, SPI_MODE0);

static constexpr uint32_t REC = 64;
static constexpr uint32_t PAGE = 256;
static constexpr uint32_t BLOCK = 65536;
#ifndef FLASHLOG_QUEUE
#define FLASHLOG_QUEUE 512
#endif
static constexpr uint32_t QLEN = FLASHLOG_QUEUE;  // records queued in RAM (512 = 32 KB)

static bool s_ok = false;
static uint32_t s_jedec = 0;
static uint32_t s_capBytes = 0;
static uint32_t s_writeIdx = 0;                  // next record index in flash
static uint8_t s_q[QLEN][REC];
static uint32_t s_qHead = 0, s_qTail = 0;        // records queued [tail, head)
static uint32_t s_dropped = 0;
static bool s_flushReq = false;
static bool s_busy = false;                      // program/erase in progress
static bool s_erasing = false;
static int32_t s_eraseBlock = -1;
static uint32_t s_lastBusyCheckUs = 0;

static inline void csLow() { digitalWrite(s_cs, LOW); }
static inline void csHigh() { digitalWrite(s_cs, HIGH); }

static void cmd(uint8_t c) {
    s_spi->beginTransaction(FLASH_SPI_SET);
    csLow(); s_spi->transfer(c); csHigh();
    s_spi->endTransaction();
}

static uint8_t status1() {
    s_spi->beginTransaction(FLASH_SPI_SET);
    csLow(); s_spi->transfer(0x05); uint8_t s = s_spi->transfer(0); csHigh();
    s_spi->endTransaction();
    return s;
}

static bool isBusy() { return status1() & 0x01; }

static void addrCmd(uint8_t c, uint32_t a) {
    s_spi->transfer(c);
    s_spi->transfer((a >> 16) & 0xFF);
    s_spi->transfer((a >> 8) & 0xFF);
    s_spi->transfer(a & 0xFF);
}

static void readBytes(uint32_t addr, uint8_t* buf, uint32_t n) {
    s_spi->beginTransaction(FLASH_SPI_SET);
    csLow();
    addrCmd(0x03, addr);
    for (uint32_t i = 0; i < n; i++) buf[i] = s_spi->transfer(0);
    csHigh();
    s_spi->endTransaction();
}

static void programPage(uint32_t addr, const uint8_t* data, uint32_t n) {
    cmd(0x06);                                   // write enable
    s_spi->beginTransaction(FLASH_SPI_SET);
    csLow();
    addrCmd(0x02, addr);
    // One buffered transfer (the byte-by-byte loop cost ~6% CPU at 1 kHz logging).
    static uint8_t tx[256];
    memcpy(tx, data, n);
    s_spi->transfer(tx, n);
    csHigh();
    s_spi->endTransaction();
    s_busy = true;
}

static void eraseBlock64k(uint32_t addr) {
    cmd(0x06);
    s_spi->beginTransaction(FLASH_SPI_SET);
    csLow();
    addrCmd(0xD8, addr);
    csHigh();
    s_spi->endTransaction();
    s_busy = true;
}

static uint32_t qCount() { return (s_qHead - s_qTail + QLEN) % QLEN; }

namespace flashlog {

bool begin() {
    const auto& b = boardcfg::get();
    if (b.flashCs == boardcfg::NONE) return false;
    s_spi = new SPIClass(boardcfg::pin(b.flashMosi), boardcfg::pin(b.flashMiso), boardcfg::pin(b.flashSck));
    s_cs = boardcfg::pin(b.flashCs);
    pinMode(s_cs, OUTPUT);
    csHigh();
    s_spi->begin();
    delay(2);
    cmd(0xAB);                                   // release from power-down
    delayMicroseconds(50);
    cmd(0x66); cmd(0x99);                        // software reset
    delayMicroseconds(100);

    s_spi->beginTransaction(FLASH_SPI_SET);
    csLow();
    s_spi->transfer(0x9F);
    uint8_t m = s_spi->transfer(0), t = s_spi->transfer(0), c = s_spi->transfer(0);
    csHigh();
    s_spi->endTransaction();
    s_jedec = ((uint32_t)m << 16) | ((uint32_t)t << 8) | c;
    if (m == 0x00 || m == 0xFF || c < 0x10 || c > 0x19) { s_ok = false; return false; }
    s_capBytes = 1UL << c;                       // 0x18 -> 16 MB

    uint32_t t0 = millis();
    while (isBusy() && millis() - t0 < 3000) { sys::watchdogKick(); }

    // Binary search for the first erased record.
    uint32_t lo = 0, hi = s_capBytes / REC;
    while (lo < hi) {
        uint32_t mid = lo + (hi - lo) / 2;
        uint8_t b;
        readBytes(mid * REC, &b, 1);
        if (b == 0xFF) hi = mid; else lo = mid + 1;
    }
    s_writeIdx = lo;
    s_qHead = s_qTail = 0;
    s_ok = true;
    return true;
}

void poll() {
    if (!s_ok) return;
    if (s_busy) {
        uint32_t now = micros();
        if (now - s_lastBusyCheckUs < 200) return;   // don't hammer the bus
        s_lastBusyCheckUs = now;
        if (isBusy()) return;
        s_busy = false;
    }

    if (s_erasing) {
        if (s_eraseBlock < 0) {
            s_erasing = false;
            s_writeIdx = 0;
            return;
        }
        eraseBlock64k((uint32_t)s_eraseBlock * BLOCK);
        s_eraseBlock--;
        return;
    }

    uint32_t n = qCount();
    if (n == 0) return;
    uint32_t addr = s_writeIdx * REC;
    if (addr + REC > s_capBytes) {                  // full
        s_dropped += n;
        s_qTail = s_qHead;
        return;
    }
    uint32_t roomInPage = (PAGE - (addr % PAGE)) / REC;
    if (n < roomInPage && !s_flushReq) return;      // wait for a full page
    uint32_t k = n < roomInPage ? n : roomInPage;

    static uint8_t buf[PAGE];
    for (uint32_t i = 0; i < k; i++) {
        memcpy(buf + i * REC, s_q[s_qTail], REC);
        s_qTail = (s_qTail + 1) % QLEN;
    }
    programPage(addr, buf, k * REC);
    s_writeIdx += k;
    if (qCount() == 0) s_flushReq = false;
}

bool append(const uint8_t rec[64]) {
    if (!s_ok || s_erasing) return false;
    if ((s_writeIdx + qCount() + 1) * REC > s_capBytes) { s_dropped++; return false; }
    uint32_t next = (s_qHead + 1) % QLEN;
    if (next == s_qTail) { s_dropped++; return false; }   // RAM queue full
    memcpy(s_q[s_qHead], rec, REC);
    s_qHead = next;
    return true;
}

void flush() { s_flushReq = true; }
bool ok() { return s_ok; }
bool full() { return s_ok && (s_writeIdx + qCount() + 1) * REC > s_capBytes; }
bool erasing() { return s_erasing; }
uint32_t capacityRecords() { return s_capBytes / REC; }
uint32_t usedRecords() { return s_writeIdx + qCount(); }
uint8_t usedPercent() {
    if (!s_ok || s_capBytes == 0) return 0;
    return (uint8_t)((uint64_t)usedRecords() * 100 / capacityRecords());
}
uint32_t jedecId() { return s_jedec; }
uint32_t droppedRecords() { return s_dropped; }
uint32_t queued() { return qCount(); }

void startErase() {
    if (!s_ok) return;
    s_qHead = s_qTail = 0;
    uint32_t usedBytes = s_writeIdx * REC;
    s_eraseBlock = usedBytes == 0 ? -1 : (int32_t)((usedBytes - 1) / BLOCK);
    s_erasing = true;
}

bool readRecord(uint32_t index, uint8_t out[64]) {
    if (!s_ok || index >= s_writeIdx) return false;
    uint32_t t0 = millis();
    while (s_busy) {
        if (!isBusy()) { s_busy = false; break; }
        if (millis() - t0 > 3000) return false;
    }
    readBytes(index * REC, out, REC);
    return true;
}

void waitIdle(uint32_t timeoutMs) {
    uint32_t t0 = millis();
    s_flushReq = true;
    while ((qCount() > 0 || s_busy || s_erasing) && millis() - t0 < timeoutMs) {
        poll();
        sys::watchdogKick();
    }
}

}  // namespace flashlog
