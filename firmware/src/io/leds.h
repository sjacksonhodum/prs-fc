#pragma once
// NeoPixel engine. Line-by-line port of web/src/shared/leds.js so the
// configurator preview matches the real strip.
#include "prs_config.h"
#include "prs_state.h"

enum class LedEffect : uint8_t { Auto, Solid, Blink, Breathe, Strobe, Rainbow, Chase, Off };

struct Rgb { uint8_t r, g, b; };

namespace leds {
void begin(const LedCfg& cfg);
// Programmer effect for all LEDs (target 0) or one LED (1-based). durationMs 0 = hold.
void setEffect(uint8_t target, LedEffect e, uint32_t color, uint32_t durationMs, uint32_t nowMs);
void clearEffects(uint8_t target);  // back to roles (0 = all)
// Compute and push one frame; call at ~30 Hz.
void update(const SystemView& s, uint32_t nowMs);
Rgb colorOf(uint8_t index);  // last computed colour (pre-brightness)
}
