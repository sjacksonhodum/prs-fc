// Splits the one continuous flash log into separate logs for the configurator:
// a new log starts at power-up, when the FC is armed and when recording
// starts (an arm and a recording start a few seconds apart count as one).
// The index (where each log starts) lives in the MCU's settings flash, so it
// survives reboots and firmware updates. Erasing clears it with the log.
#pragma once
#include <stdint.h>

namespace logindex {
enum Reason : uint8_t { BOOT = 0, ARM = 1, RECORD = 2 };

void begin();                        // after flashlog::begin()
void start(Reason r);                // a new log starts here (merged if the last one just began)
void clear();                        // the log flash was erased
void noteMaxAlt(float m);            // max altitude of the current log (at landing)

int count();
// Log i (0 = oldest): first record, number of records, why it started, GPS time (0 = unknown), max alt (m).
bool get(int i, uint32_t& first, uint32_t& records, uint8_t& reason, uint32_t& unixTime, float& maxAltM);
}
