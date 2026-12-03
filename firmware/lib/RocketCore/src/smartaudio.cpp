#include "smartaudio.h"
#include <string.h>

namespace sa {

uint8_t crc8(const uint8_t* p, size_t n) {
  uint8_t c = 0;
  while (n--) {
    c ^= *p++;
    for (int i = 0; i < 8; i++) c = (c & 0x80) ? (uint8_t)((c << 1) ^ 0xD5) : (uint8_t)(c << 1);
  }
  return c;
}

size_t request(uint8_t* out, uint8_t cmd, const uint8_t* payload, uint8_t len) {
  out[0] = 0x00;
  out[1] = 0xAA;
  out[2] = 0x55;
  out[3] = (uint8_t)((cmd << 1) | 1);
  out[4] = len;
  if (len) memcpy(out + 5, payload, len);
  out[5 + len] = crc8(out + 1, 4 + len);
  return 6 + len;
}

bool Parser::push(uint8_t b) {
  if (n_ == 0 && b != 0xAA) return false;
  if (n_ == 1 && b != 0x55) { n_ = b == 0xAA ? 1 : 0; return false; }
  if (n_ >= sizeof buf_) { n_ = 0; return false; }
  buf_[n_++] = b;
  if (n_ < 4) return false;
  uint8_t len = buf_[3];
  if (len > sizeof buf_ - 5) { n_ = 0; return false; }
  // len counts the data only: frame = 4 + len + crc
  if (n_ == 4 + len + 1 && crc8(buf_, 4 + len) == buf_[4 + len]) {
    cmd_ = buf_[2];
    dataLen_ = len;
    n_ = 0;
    return true;
  }
  // len includes the crc: frame = 4 + len
  if (n_ == 4 + len && len && crc8(buf_, 3 + len) == buf_[3 + len]) {
    cmd_ = buf_[2];
    dataLen_ = len - 1;
    n_ = 0;
    return true;
  }
  if (n_ > 4 + len) n_ = 0;
  return false;
}

bool decodeSettings(uint8_t cmd, const uint8_t* d, uint8_t len, Settings& out) {
  uint8_t version = cmd == 0x01 ? 1 : cmd == 0x09 ? 2 : cmd == 0x11 ? 3 : 0;
  if (!version || len < 5) return false;
  out.version = version;
  out.channel = d[0];
  out.power = d[1];
  out.mode = d[2];
  out.freqMHz = (uint16_t)((d[3] << 8) | d[4]);
  out.levels = 0;
  if (version == 3 && len >= 7) {
    out.power = d[5];                                   // current power in dBm
    out.levels = d[6] + 1 > 8 ? 8 : d[6] + 1;
    for (uint8_t i = 0; i < out.levels && 7 + i < len; i++) out.levelDbm[i] = d[7 + i];
  }
  return true;
}

}  // namespace sa
