// SX1262 set-up shared by both radios, and the over-the-air packet header.
//
// Every LoRa packet:  [net][flags][seq][CRSF frames...]   (LoRa CRC on)
//   net    network id (settings), packets with another id are ignored
//   flags  bits 7..4 protocol version (1)
//          bit 0  WINDOW  rocket -> ground: the rocket listens right after
//                         this packet, so the ground may send now
//          bit 1  UPLINK  ground -> rocket
//   seq    per-direction packet counter (loss statistics)
// The CRSF frames are exactly what the FC writes to / reads from its link
// UART (lib/RocketCore/src/rocket_proto.h), so the configurator decodes the
// same bytes it already understands from ELRS.
#pragma once
#include <Arduino.h>
#include <RadioLib.h>
#include "settings.h"

namespace air {
constexpr uint8_t VERSION = 1;
constexpr uint8_t F_WINDOW = 0x01;
constexpr uint8_t F_UPLINK = 0x02;
constexpr size_t HDR = 3;
constexpr size_t MAX_PACKET = 180;     // bytes per LoRa packet (header included)
constexpr size_t MAX_UPLINK = HDR + 64;

inline uint8_t flags(uint8_t bits) { return (uint8_t)(VERSION << 4) | bits; }
inline bool versionOk(uint8_t f) { return (f >> 4) == VERSION; }
}  // namespace air

extern SX1262 radio;

namespace prsradio {
// (Re)initialise with the current settings. Returns RadioLib status (0 = OK).
int begin();
bool ok();
int lastStatus();
// Set from the DIO1 interrupt (TX done / RX done). Clear it after handling.
extern volatile bool irq;
uint32_t airtimeUs(size_t len);
// How long the rocket keeps listening after a WINDOW packet: the longest
// uplink packet plus turnaround margin.
uint32_t windowMs();
}  // namespace prsradio

void hexLine(Print& out, const uint8_t* p, size_t n);   // "c8 2f 80 ..."
size_t parseHex(const char* s, uint8_t* out, size_t cap);
