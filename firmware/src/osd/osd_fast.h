#pragma once
// Fast OSD elements. The normal OSD refreshes at ~12 Hz; DEBUGLEDINPUT is
// redrawn every video frame (50/60 Hz, the physical limit of analog video)
// and only when its value changed, so a status LED on a GPIO input shows
// with at most one frame of latency. Short pulses are stretched by gpio_in.
#include "prs_config.h"

struct OsdWriter {
  // Write raw character codes (see the charmap in docs/PROTOCOL.md) at a cell.
  virtual void write(uint8_t x, uint8_t y, const uint8_t* codes, uint8_t len) = 0;
};

namespace osd_fast {
// Call from the vertical-sync interrupt handler or as soon as the frame
// counter changes. Cheap when nothing changed.
void frame(const DebugInputCfg& cfg, bool high, OsdWriter& out);
}

// Analog OSD symbol codes (web/src/shared/osdfont.js -> SYMBOLS)
constexpr uint8_t SYM_DOT = 0x01, SYM_RING = 0x02, SYM_HALF = 0x03, SYM_DEGREE = 0x04;
