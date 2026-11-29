// What gets logged, and how often.
//  * On the pad: 2 Hz to flash + a RAM ring of full-rate samples.
//  * At launch: the ring (the 1.5 s BEFORE launch) is written first, then
//    100 Hz for the whole flight.
//  * Landed: back to 2 Hz (keeps the GPS track for hours).
#pragma once
#include <Arduino.h>
#include "rocket_proto.h"
namespace logger {
void begin();
void poll();
void session(const char* note);
void event(uint8_t code, uint8_t severity, int32_t value, const char* text);
bool active();
}
