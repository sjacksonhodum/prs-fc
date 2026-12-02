// What gets logged, and how often (rates in config.h).
//  * Pad: LOG_RATE_PAD_HZ, plus a RAM ring of full-rate samples.
//  * Launch: the ring (LOG_PRETRIGGER_MS before launch) is written first, then
//    every IMU sample up to LOG_RATE_FLIGHT_HZ.
//  * Landed: back to the pad rate.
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
