// Radio link on the link UART: the PRS LoRa radio (CRSF-framed telemetry and
// commands) or MAVLink 2 (mav_link.h). Mode and UART come from the settings.
#pragma once
#include <Arduino.h>
#include "rocket_proto.h"

namespace link {
void begin();
void poll();                                     // call every loop
uint8_t mode();                                  // LINK_MODE_LORA / LINK_MODE_MAVLINK
const char* modeName();                          // "lora" / "mavlink"
const char* pads();                              // the link UART's pad names
void queueEvent(const proto::EventMsg& e);       // sent several times for reliability
// Set by main: command handler
typedef bool (*CommandHandler)(const proto::CommandMsg& c);   // false = refused
void onCommand(CommandHandler h);
void setBaud(uint32_t baud);      // runtime change (console 'linkbaud')
uint32_t baud();
uint32_t rawRxBytes();
void setRate(uint32_t bytesPerSec);   // telemetry budget, until reboot (console 'tlmrate')
uint32_t rate();            // every byte from the receiver, valid or not
uint32_t goodFrames();
// Radio passthrough (MSP RADIO_PT): the configurator talks to the rocket
// LoRa radio through the FC's USB. While active, telemetry pauses and every
// byte from the radio goes to the configurator. Ends 4 s after the last call.
// Writes `in` to the radio, returns the bytes the radio sent since the last call.
size_t passthrough(const uint8_t* in, size_t n, uint8_t* out, size_t cap);
bool passthroughActive();
// USB bridge (MSP RADIO_BRIDGE): USB bytes go straight to the radio and back,
// like a USB-serial adapter, until the host sends BRIDGE_END, 30 s pass
// without USB bytes, or the rocket is in flight. Telemetry and the
// console / MSP are paused meanwhile.
constexpr const char* BRIDGE_END = "\n@@PRS-BRIDGE-END@@\n";
void bridgeBegin();
bool bridging();
void bridgePoll();
// Downlink statistics per frame type ("fast", "status", "gps", ...).
struct FrameInfo { const char* name; uint32_t count; float rateHz; uint32_t ageMs; const uint8_t* bytes; uint8_t len; };
int frameKinds();
bool frameStat(int index, FrameInfo& out);   // false if that type was never sent
}
