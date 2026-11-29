// Buzzer + status LED patterns.
#pragma once
#include <Arduino.h>
namespace beeper {
void begin();
void poll();                         // drives patterns from rocket state
void chirp(uint8_t count, uint16_t onMs = 60, uint16_t offMs = 120);   // one-shot
}
