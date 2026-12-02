#pragma once
// Pads the I/O core may use (motor pads as GPIO, LED pad) and pins it must
// never touch. The tables are per board: include/boards/<board>_pads.h.
#include <Arduino.h>

struct PadDef {
  const char* pad;   // "M1", "LED" or nullptr for plain GPIO
  const char* pin;   // "PB0"
  bool timer;        // has a timer channel: PWM, servo, NeoPixel capable
};

#if defined(BOARD_FOXEER_H743)
#include "boards/foxeer_h743_pads.h"
#else
#error "No pad table for this board (docs/PORTING.md)"
#endif

// "PB0" -> Arduino pin number, or NC (0xFFFFFFFF) when invalid or reserved.
inline uint32_t prsPin(const char* name) {
  if (!name || name[0] != 'P' || name[1] < 'A' || name[1] > 'K') return NC;
  for (const char* r : PRS_RESERVED) if (!strcmp(r, name)) return NC;
  int num = atoi(name + 2);
  if (num < 0 || num > 15) return NC;
  PinName pn = (PinName)(((name[1] - 'A') << 4) | num);
  return pinNametoDigitalPin(pn);
}
