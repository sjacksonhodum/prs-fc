// GPS on USART6. Autobauds (9600..230400), configures u-blox M8/M9/M10
// modules (airborne <4g dynamic model, 10 Hz, UBX NAV-PVT) and falls back to
// plain NMEA (GGA + RMC) for any other GPS.
#pragma once
#include <Arduino.h>
#include "state.h"

namespace gps {
void begin();
void poll(GpsState& g);    // call every loop
const char* statusText();
}
