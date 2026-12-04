#pragma once
// Pins the I/O core (motor pads as GPIO, DVR trigger, LEDs) may use: any pin
// the board config doesn't give to a sensor, bus or UART (src/boardcfg.h).
#include <Arduino.h>
#include "boardcfg.h"

// "PB0" -> Arduino pin number, or NC (0xFFFFFFFF) when invalid or reserved.
inline uint32_t prsPin(const char* name) {
  uint8_t p = boardcfg::parse(name);
  if (p == boardcfg::NONE || boardcfg::reserved(p)) return NC;
  return boardcfg::pin(p);
}
