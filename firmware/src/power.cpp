#include "power.h"
#include "prs_board.h"
#include "settings.h"
#include "config.h"
#include "stm32yyxx_ll_adc.h"
#include "boardcfg.h"

static uint32_t s_lastMs = 0;
static uint32_t s_lowSinceMs = 0;
static bool s_first = true;
static uint32_t s_cellDetectMs = 0;
static uint8_t s_candidate = 0;
static uint32_t s_tempMs = 0;

// STM32 die temperature from the internal sensor and its factory calibration
// (TS_CAL1 at 30 C, TS_CAL2 at 110/130 C, both 16-bit raw at 3.3 V).
static float readMcuTemp() {
#if defined(ATEMP) && defined(TEMPSENSOR_CAL1_ADDR)
    int32_t raw16 = (int32_t)analogRead(ATEMP) << 4;      // 12-bit read -> 16-bit scale
    int32_t c1 = *TEMPSENSOR_CAL1_ADDR, c2 = *TEMPSENSOR_CAL2_ADDR;
    if (c2 <= c1) return NAN;
    return (float)(raw16 - c1) * (float)(TEMPSENSOR_CAL2_TEMP - TEMPSENSOR_CAL1_TEMP) / (float)(c2 - c1)
           + (float)TEMPSENSOR_CAL1_TEMP;
#else
    return NAN;
#endif
}

namespace power {

void begin() {
    analogReadResolution(12);
    s_lastMs = millis();
    s_cellDetectMs = millis() + 1500;     // let the voltage settle
}

void poll(PowerState& p) {
    uint32_t now = millis();
    if (now - s_lastMs < 20) return;
    float dt = (now - s_lastMs) * 0.001f;
    s_lastMs = now;
    if (now - s_tempMs >= 500) {             // 2 Hz: it changes slowly
        s_tempMs = now;
        float t = readMcuTemp();
        if (t > -40 && t < 150) R.mcuTempC = isnan(R.mcuTempC) ? t : R.mcuTempC + (t - R.mcuTempC) * 0.3f;
    }

    // The Foxeer's battery pins are analog-only pads (PC3_C), so its build
    // keeps the compiled-in pin; generic boards use the board config.
#ifdef VBAT_ADC_PIN
    uint32_t vbatPin = VBAT_ADC_PIN;
#else
    uint32_t vbatPin = boardcfg::pin(boardcfg::get().vbat);
#endif
    float v = vbatPin == (uint32_t)NC ? 0 : analogRead(vbatPin) * (3.3f / 4095.0f) * (settings::get().vbatScale10 / 10.0f);
#if PDB_ENABLED
    float iv = CURRENT_OFFSET_V;   // the Curr pin drives power-board CH2: no current sensing
#else
    uint32_t currPin = boardcfg::pin(boardcfg::get().curr);
    float iv = currPin == (uint32_t)NC ? CURRENT_OFFSET_V : analogRead(currPin) * (3.3f / 4095.0f);
#endif
    float i = (iv - CURRENT_OFFSET_V) * CURRENT_SCALE_A_PER_V;
    if (i < 0) i = 0;
    // On USB power only (no battery) the current sensor is unpowered and
    // floats (read ~11 A on the bench) - ignore it.
    if (v < 3.0f) i = 0;
    if (s_first) { p.vbat = v; p.current = i; s_first = false; }
    p.vbat += (v - p.vbat) * 0.1f;        // ~200 ms low-pass
    p.current += (i - p.current) * 0.2f;
    p.mah += p.current * dt * (1000.0f / 3600.0f);

    // Cell count. Below 5 V there is no pack (USB only: the input reads ~4 V
    // through the board), so don't guess. A pack plugged in after USB, or a
    // different pack, is picked up once its voltage has been steady for 1.5 s.
    if (settings::get().cells > 0) p.cells = settings::get().cells;
    else if (p.vbat < 4.5f) { p.cells = 0; s_cellDetectMs = now + 1500; }
    else if (p.vbat > 5.0f) {
        uint8_t n = (uint8_t)((p.vbat / 4.35f) + 0.999f);   // ceil: 4.35 V = a full LiHV cell
        if (n != p.cells) {
            if (s_candidate != n) { s_candidate = n; s_cellDetectMs = now + 1500; }
            // only ever go UP on its own: a sagging pack must not turn 4S into 3S mid-flight
            else if (now > s_cellDetectMs && n > p.cells) p.cells = n;
        } else s_candidate = n;
    }
    // Low battery: sustained 5 s below threshold (ignores sag spikes).
    const float lowV = settings::get().cellLowV;
    if (p.cells > 0 && p.vbat / p.cells < lowV) {
        if (s_lowSinceMs == 0) s_lowSinceMs = now;
        if (now - s_lowSinceMs > 5000) p.low = true;
    } else {
        s_lowSinceMs = 0;
        if (p.cells > 0 && p.vbat / p.cells > lowV + 0.15f) p.low = false;
    }
}

}  // namespace power
