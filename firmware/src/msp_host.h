// MSP v2 server for the web configurator (docs/PROTOCOL.md), on USB next to
// the text console. Translates the flight core's state into the configurator's
// telemetry frame, status and config JSON, and its commands into runCommand().
#pragma once
#include <Arduino.h>

namespace msphost {
// Console byte hook. Returns true if the byte belongs to an MSP frame.
// `lineEmpty`: the console has no partial text line (a '$' starts a frame).
bool feed(uint8_t b, bool lineEmpty);
void poll();                         // telemetry stream
bool active();                       // a configurator spoke to us recently
// Unsolicited EVENT frame (from postEvent).
void pushEvent(uint8_t code, uint8_t severity, const char* text);
// Flight state -> configurator phase index (constants.js PHASES).
uint8_t phase();
}
