#pragma once
// Pad table for each target. Mirrors BOARD_TARGETS in web/src/shared/constants.js.
// Pin names are placeholders until the real board target files are imported.
#include <Arduino.h>

struct PadDef {
  const char* pad;   // "M1", "LED", "BZ" or nullptr for plain GPIO
  const char* pin;   // "PB0"
  bool timer;        // has a timer channel: PWM, servo, NeoPixel capable
};

#if defined(PRS_TARGET_FOXEER_H743_V1)
static const PadDef PRS_PADS[] = {
  {"M1", "PB0", true}, {"M2", "PB1", true}, {"M3", "PA0", true}, {"M4", "PA1", true},
  {"M5", "PA2", true}, {"M6", "PA3", true}, {"M7", "PD12", true}, {"M8", "PD13", true},
  {"LED", "PA8", true}, {"BZ", "PC13", false},
};
#else  // Foxeer F722 V4
static const PadDef PRS_PADS[] = {
  {"M1", "PB0", true}, {"M2", "PB1", true}, {"M3", "PA2", true}, {"M4", "PA3", true},
  {"LED", "PA8", true}, {"BZ", "PC13", false},
};
#endif
static constexpr uint8_t PRS_PAD_COUNT = sizeof(PRS_PADS) / sizeof(PRS_PADS[0]);

// "PB0" -> Arduino pin number, or NC (0xFFFFFFFF) when invalid.
inline uint32_t prsPin(const char* name) {
  if (!name || name[0] != 'P' || name[1] < 'A' || name[1] > 'K') return NC;
  int num = atoi(name + 2);
  if (num < 0 || num > 15) return NC;
  PinName pn = (PinName)(((name[1] - 'A') << 4) | num);
  return pinNametoDigitalPin(pn);
}
