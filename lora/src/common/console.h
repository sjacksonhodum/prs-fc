// Text commands, from the radio's own USB port or, on the rocket radio,
// through the flight computer (FC passthrough: lines start with "@PRS ").
//   CFG? / CFG k=v ... / CFG defaults        radio settings (settings.h)
//   ID?                                      "# PRS-LORA <role> <fw>"
//   OTA <size>                               start a firmware update (app image)
//   OTAW <offset> <crc32 hex> <base64>       one chunk; answered "# OTA OK <next offset>"
//   OTAEND                                   verify, switch to the new image, restart
//   OTAABORT
// Replies are lines starting with "# ".
#pragma once
#include <Arduino.h>

// Returns true if the line was a console command. `radioChanged`: settings
// changed, re-initialise the radio.
bool consoleLine(const char* line, Print& out, bool& radioChanged);
bool otaActive();
uint32_t crc32Update(uint32_t crc, const uint8_t* p, size_t n);
