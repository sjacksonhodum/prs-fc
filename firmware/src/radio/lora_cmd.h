#pragma once
// LoRa uplink commands from the ground station (web/src/shared/lora.js).
//   'K' seq cmd arg key crc8      6 bytes, CRC-8/DVB-S2 over the first 5
// The command set cannot arm the FC or fire pyro; that is enforced here too.
#include <stdint.h>

enum class GsCmd : uint8_t {
  RecStart = 1, RecStop = 2, BeaconOn = 3, BeaconOff = 4, VtxPit = 5, VtxRun = 6,
  Idle = 7, Wake = 8, OsdProfile = 9, LedsStrobe = 10, Ping = 11,
};

struct GsCommand { GsCmd cmd; uint8_t arg; uint8_t seq; };

// Returns true and fills `out` for a valid, new command addressed to `key`.
// Repeated packets (same seq) are ignored so a retransmit doesn't toggle twice.
bool loraDecodeCommand(const uint8_t* buf, uint8_t len, uint8_t key, GsCommand& out);
