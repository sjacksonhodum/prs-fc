#include "system.h"
#include "prs_board.h"
#include "config.h"
#include "rocket_proto.h"
#include <IWatchdog.h>
#include <string.h>

// RTC backup register map (20 registers on F4, 32 on F7 / H7; 0-19 used)
//  BKP0  magic
//  BKP1  boot counter
//  BKP2  DFU request magic
//  BKP3  snapshot magic | state
//  BKP4.. snapshot payload
static constexpr uint32_t MAGIC_BOOT = 0x52534B33;   // 'RSK3'
static constexpr uint32_t MAGIC_DFU  = 0xDF00B007;
static constexpr uint32_t MAGIC_SNAP = 0x5A5A0000;

static uint8_t s_reset = proto::RST_OTHER;
static uint16_t s_boot = 0;
static bool s_wdt = false;

static volatile uint32_t* bkp(int i) { return &RTC->BKP0R + i; }

static void backupAccess() {
#if defined(STM32H7xx)
    __HAL_RCC_RTC_CLK_ENABLE();           // RTCAPB clock (needed for BKP regs)
#else
    __HAL_RCC_PWR_CLK_ENABLE();
#endif
    HAL_PWR_EnableBkUpAccess();
}

static void jumpToBootloader() {
    const uint32_t addr = BOOTLOADER_ADDR;
    __disable_irq();
    SysTick->CTRL = 0;
    HAL_RCC_DeInit();
    for (int i = 0; i < 8; i++) { NVIC->ICER[i] = 0xFFFFFFFF; NVIC->ICPR[i] = 0xFFFFFFFF; }
#if defined(__DCACHE_PRESENT) && (__DCACHE_PRESENT == 1U)
    SCB_DisableDCache();
    SCB_DisableICache();
#endif
#if defined(STM32F4xx)
    __HAL_RCC_SYSCFG_CLK_ENABLE();
    __HAL_SYSCFG_REMAPMEMORY_SYSTEMFLASH();   // F4: the ROM bootloader expects system memory at 0
#endif
    __enable_irq();
    uint32_t sp = *(volatile uint32_t*)addr;
    uint32_t pc = *(volatile uint32_t*)(addr + 4);
    __set_MSP(sp);
    ((void (*)(void))pc)();
    while (1) {}
}

namespace sys {

void earlyInit() {
    // ---- reset cause (read before anything clears it)
#if defined(STM32H7xx)
    uint32_t rsr = RCC->RSR;
    if (rsr & (RCC_RSR_IWDG1RSTF | RCC_RSR_WWDG1RSTF)) s_reset = proto::RST_WATCHDOG;
    else if (rsr & RCC_RSR_BORRSTF && !(rsr & RCC_RSR_PORRSTF)) s_reset = proto::RST_BROWNOUT;
    else if (rsr & RCC_RSR_PORRSTF) s_reset = proto::RST_POWER_ON;
    else if (rsr & RCC_RSR_SFTRSTF) s_reset = proto::RST_SOFTWARE;
    else if (rsr & RCC_RSR_PINRSTF) s_reset = proto::RST_PIN;
    else s_reset = proto::RST_OTHER;
    RCC->RSR |= RCC_RSR_RMVF;
#else
    uint32_t csr = RCC->CSR;
    if (csr & (RCC_CSR_IWDGRSTF | RCC_CSR_WWDGRSTF)) s_reset = proto::RST_WATCHDOG;
    else if (csr & RCC_CSR_BORRSTF && !(csr & RCC_CSR_PORRSTF)) s_reset = proto::RST_BROWNOUT;
    else if (csr & RCC_CSR_PORRSTF) s_reset = proto::RST_POWER_ON;
    else if (csr & RCC_CSR_SFTRSTF) s_reset = proto::RST_SOFTWARE;
    else if (csr & RCC_CSR_PINRSTF) s_reset = proto::RST_PIN;
    else s_reset = proto::RST_OTHER;
    RCC->CSR |= RCC_CSR_RMVF;
#endif

    backupAccess();
    if (*bkp(2) == MAGIC_DFU) {
        *bkp(2) = 0;
        jumpToBootloader();
    }
    if (*bkp(0) != MAGIC_BOOT || s_reset == proto::RST_POWER_ON) {
        // Cold boot: backup domain content is meaningless.
        if (*bkp(0) != MAGIC_BOOT) *bkp(1) = 0;
        *bkp(0) = MAGIC_BOOT;
        *bkp(3) = 0;
    }
    *bkp(1) = *bkp(1) + 1;
    s_boot = (uint16_t)*bkp(1);

#if defined(STM32H7xx)
    // USB clock: the core runs USB from HSI48 (crystal independent).
    // Lock HSI48 to the USB start-of-frame packets for spec accuracy.
    __HAL_RCC_CRS_CLK_ENABLE();
    RCC_CRSInitTypeDef crs = {};
    crs.Prescaler = RCC_CRS_SYNC_DIV1;
    crs.Source = RCC_CRS_SYNC_SOURCE_USB1;
    crs.Polarity = RCC_CRS_SYNC_POLARITY_RISING;
    crs.ReloadValue = __HAL_RCC_CRS_RELOADVALUE_CALCULATE(48000000, 1000);
    crs.ErrorLimitValue = 34;
    crs.HSI48CalibrationValue = 32;
    HAL_RCCEx_CRSConfig(&crs);
#endif
}

uint8_t resetReason() { return s_reset; }
uint16_t bootCount() { return s_boot; }

const char* resetReasonName(uint8_t r) {
    switch (r) {
    case proto::RST_POWER_ON: return "POWER-ON";
    case proto::RST_PIN: return "RESET-PIN";
    case proto::RST_BROWNOUT: return "BROWNOUT";
    case proto::RST_WATCHDOG: return "WATCHDOG";
    case proto::RST_SOFTWARE: return "SOFTWARE";
    default: return "OTHER";
    }
}

static uint32_t s_wdtUs = 0;

void watchdogBegin(uint32_t ms) {
    s_wdtUs = ms * 1000UL;
    IWatchdog.begin(ms * 1000UL);
    s_wdt = true;
}

void watchdogKick() {
    if (s_wdt) IWatchdog.reload();
}

void watchdogStretch(bool on) {
    if (!s_wdt) return;
    IWatchdog.set(on ? 8000000UL : s_wdtUs);
    IWatchdog.reload();
}

// Snapshot packing: floats stored as raw bits.
static uint32_t fbits(float f) { uint32_t u; memcpy(&u, &f, 4); return u; }
static float bitsf(uint32_t u) { float f; memcpy(&f, &u, 4); return f; }

void saveSnapshot(const FlightComputer::Snapshot& s) {
    // Write payload first, then the magic+state word last, so a reset in the
    // middle of saving leaves either the old or no valid snapshot.
    *bkp(3) = 0;
    *bkp(4) = fbits(s.groundPa);
    for (int i = 0; i < 3; i++) *bkp(5 + i) = fbits(s.axisUp[i]);
    for (int i = 0; i < 3; i++) *bkp(8 + i) = fbits(s.gyroBias[i]);
    *bkp(11) = fbits(s.maxAltM);
    *bkp(12) = fbits(s.maxVelMs);
    *bkp(13) = fbits(s.velMs);
    *bkp(14) = s.flightMs;
    *bkp(15) = s.apogeeFlightMs;
    *bkp(17) = fbits(s.gCal);
    *bkp(18) = fbits(s.tempCoef);
    *bkp(19) = fbits(s.tRef);
    uint32_t x = MAGIC_SNAP | s.state;
    for (int i = 4; i <= 15; i++) x ^= *bkp(i) * (uint32_t)(i * 2654435761u);
    *bkp(16) = x;
    *bkp(3) = MAGIC_SNAP | s.state;
}

bool loadSnapshot(FlightComputer::Snapshot& s) {
    uint32_t m = *bkp(3);
    if ((m & 0xFFFF0000) != MAGIC_SNAP) return false;
    uint32_t x = m;
    for (int i = 4; i <= 15; i++) x ^= *bkp(i) * (uint32_t)(i * 2654435761u);
    if (x != *bkp(16)) return false;
    s.state = m & 0xFF;
    s.groundPa = bitsf(*bkp(4));
    for (int i = 0; i < 3; i++) s.axisUp[i] = bitsf(*bkp(5 + i));
    for (int i = 0; i < 3; i++) s.gyroBias[i] = bitsf(*bkp(8 + i));
    s.maxAltM = bitsf(*bkp(11));
    s.maxVelMs = bitsf(*bkp(12));
    s.velMs = bitsf(*bkp(13));
    s.flightMs = *bkp(14);
    s.apogeeFlightMs = *bkp(15);
    s.gCal = bitsf(*bkp(17));
    s.tempCoef = bitsf(*bkp(18));
    s.tRef = bitsf(*bkp(19));
    using proto::FlightState;
    FlightState st = (FlightState)s.state;
    return st == FlightState::BOOST || st == FlightState::COAST || st == FlightState::DESCENT;
}

void clearSnapshot() { *bkp(3) = 0; }

void rebootToDfu() {
    *bkp(2) = MAGIC_DFU;
    delay(50);
    NVIC_SystemReset();
}

void reboot() {
    clearSnapshot();
    NVIC_SystemReset();
}

uint32_t uniqueId() {
    return HAL_GetUIDw0() ^ HAL_GetUIDw1() ^ HAL_GetUIDw2();
}

}  // namespace sys
