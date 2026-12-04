// MCU-level services: reset cause, USB clock recovery, watchdog, RTC backup
// registers (survive a reset -> warm-restart recovery), DFU bootloader jump.
#pragma once
#include <Arduino.h>
#include "flight.h"

namespace sys {

void earlyInit();                // call first thing in setup()
uint8_t resetReason();           // proto::ResetReason
const char* resetReasonName(uint8_t r);
uint16_t bootCount();

void watchdogBegin(uint32_t timeoutMs);
void watchdogKick();
void watchdogStretch(bool on);   // long timeout around a blocking flash erase (F4 / F7)

// Warm-restart snapshot in RTC backup registers.
void saveSnapshot(const FlightComputer::Snapshot& s);
bool loadSnapshot(FlightComputer::Snapshot& s);    // valid + in-flight?
void clearSnapshot();

void rebootToDfu();              // reboot into the STM32 ROM USB bootloader
void reboot();
uint32_t uniqueId();

}  // namespace sys
