#pragma once
// GPIO inputs captured on edges (EXTI), not polled. Each input keeps its
// level, an edge counter and a "stretched" level so a pulse shorter than one
// video frame still shows on the OSD (DEBUGLEDINPUT).
#include "prs_config.h"

namespace gpio_in {
void begin(const InputCfg* cfg, uint8_t n);
bool level(uint8_t id);                  // raw level after invert (1-based id)
bool shown(uint8_t id, uint32_t nowMs);  // level with pulse stretch
uint32_t edges(uint8_t id);
uint8_t mask(uint32_t nowMs);            // stretched levels, bit n = input n+1
// Edge since the last call (for pin_high / pin_low program events).
// Returns +1 rising, -1 falling, 0 none.
int8_t takeEdge(uint8_t id, uint32_t nowMs);
}
