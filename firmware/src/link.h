// ExpressLRS / CRSF link on USART1: telemetry down, commands up.
#pragma once
#include <Arduino.h>
#include "rocket_proto.h"

namespace link {
void begin();
void poll();                                     // call every loop
void queueEvent(const proto::EventMsg& e);       // sent several times for reliability
// Set by main: command handler
typedef void (*CommandHandler)(const proto::CommandMsg& c);
void onCommand(CommandHandler h);
void setBaud(uint32_t baud);      // runtime change (console 'linkbaud')
uint32_t baud();
uint32_t rawRxBytes();
void setRate(uint32_t bytesPerSec);   // telemetry budget, until reboot (console 'tlmrate')
uint32_t rate();            // every byte from the receiver, valid or not
uint32_t goodFrames();
// Downlink statistics per frame type ("fast", "status", "gps", ...).
struct FrameInfo { const char* name; uint32_t count; float rateHz; uint32_t ageMs; const uint8_t* bytes; uint8_t len; };
int frameKinds();
bool frameStat(int index, FrameInfo& out);   // false if that type was never sent
}
