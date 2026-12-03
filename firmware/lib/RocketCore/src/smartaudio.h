// TBS SmartAudio (VTX control on one wire, 4800 baud 8N2, half duplex).
//
// Request:  00 AA 55 (cmd<<1)|1 len payload... crc8
// Response: AA 55 cmd len data... crc8
// crc8 = poly 0xD5 over AA..last data byte. The leading 00 wakes the VTX's UART.
// GET_SETTINGS answers with cmd 0x01 (v1), 0x09 (v2.0) or 0x11 (v2.1); v2.1
// also lists its power levels in dBm.
#pragma once
#include <stdint.h>
#include <stddef.h>

namespace sa {

enum Cmd : uint8_t { GET_SETTINGS = 0x01, SET_POWER = 0x02, SET_CHANNEL = 0x03, SET_FREQ = 0x04, SET_MODE = 0x05 };
// SET_MODE bits (v2.0 / v2.1)
enum : uint8_t { MODE_PIT_IN_RANGE = 0x01, MODE_PIT_OUT_RANGE = 0x02, MODE_PIT = 0x04, MODE_UNLOCKED = 0x08 };

uint8_t crc8(const uint8_t* p, size_t n);
// Returns the request length written to out (at least 16 bytes).
size_t request(uint8_t* out, uint8_t cmd, const uint8_t* payload, uint8_t len);

struct Settings {
  uint8_t version = 0;       // 1, 2 (2.0) or 3 (2.1)
  uint8_t channel = 0;       // band * 8 + channel, 0..47
  uint8_t power = 0;         // power index (v1/v2) or dBm (v2.1)
  uint8_t mode = 0;          // raw mode byte
  uint16_t freqMHz = 0;
  uint8_t levels = 0;        // v2.1: number of power levels
  uint8_t levelDbm[8] = {0};
  bool pit() const { return version >= 2 && (mode & 0x02); }   // "PIT mode active" status bit
};

// Byte-at-a-time response parser. Some VTXs count the CRC in `len`, some
// don't, so both are tried.
class Parser {
 public:
  bool push(uint8_t b);                 // true when a response is complete and valid
  uint8_t cmd() const { return cmd_; }  // response command byte
  const uint8_t* data() const { return buf_ + 4; }
  uint8_t len() const { return dataLen_; }
  void reset() { n_ = 0; }
 private:
  uint8_t buf_[40];
  uint8_t n_ = 0, cmd_ = 0, dataLen_ = 0;
};

// GET_SETTINGS response -> settings. False if it isn't one.
bool decodeSettings(uint8_t cmd, const uint8_t* d, uint8_t len, Settings& out);

}  // namespace sa
