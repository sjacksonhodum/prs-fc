#include "mavlink.h"

namespace mav {

uint16_t crcAccumulate(uint8_t b, uint16_t crc) {
  uint8_t t = b ^ (uint8_t)(crc & 0xFF);
  t ^= (uint8_t)(t << 4);
  return (uint16_t)((crc >> 8) ^ ((uint16_t)t << 8) ^ ((uint16_t)t << 3) ^ (t >> 4));
}

uint16_t crc(const uint8_t* p, size_t n, uint16_t c) {
  while (n--) c = crcAccumulate(*p++, c);
  return c;
}

size_t encode(uint8_t* out, uint8_t seq, uint8_t sys, uint8_t comp, uint32_t id, uint8_t crcExtra,
              const void* payload, uint8_t len) {
  const uint8_t* p = (const uint8_t*)payload;
  while (len > 1 && p[len - 1] == 0) len--;      // v2 payload truncation (keeps at least one byte)
  out[0] = MAGIC_V2;
  out[1] = len;
  out[2] = 0;                                     // incompat flags (no signing)
  out[3] = 0;
  out[4] = seq;
  out[5] = sys;
  out[6] = comp;
  out[7] = id & 0xFF;
  out[8] = (id >> 8) & 0xFF;
  out[9] = (id >> 16) & 0xFF;
  memcpy(out + 10, p, len);
  uint16_t c = crc(out + 1, 9 + len);
  c = crcAccumulate(crcExtra, c);
  out[10 + len] = c & 0xFF;
  out[11 + len] = c >> 8;
  return 12 + len;
}

bool Parser::push(uint8_t b) {
  switch (st_) {
    case 0:
      if (b == MAGIC_V2 || b == MAGIC_V1) {
        buf_[0] = b;
        n_ = 1;
        st_ = 1;
      }
      return false;
    case 1:                                       // length byte
      buf_[n_++] = b;
      need_ = (buf_[0] == MAGIC_V2 ? 10 : 6) + b + 2;
      st_ = 2;
      return false;
    default:
      buf_[n_++] = b;
      if (buf_[0] == MAGIC_V2 && n_ == 3 && (b & 0x01)) {   // signed frame: 13 more bytes
        need_ += 13;
      }
      if (n_ < need_) return false;
      st_ = 0;
      return finish();
  }
}

bool Parser::finish() {
  bool v2 = buf_[0] == MAGIC_V2;
  uint8_t len = buf_[1];
  size_t hdr = v2 ? 10 : 6;
  uint32_t id = v2 ? (buf_[7] | (buf_[8] << 8) | ((uint32_t)buf_[9] << 16)) : buf_[5];
  int extra = crcExtra(id);
  if (extra < 0) return false;                    // not ours: can't check, ignore quietly
  uint16_t c = crc(buf_ + 1, hdr - 1 + len);
  c = crcAccumulate((uint8_t)extra, c);
  if ((c & 0xFF) != buf_[hdr + len] || (c >> 8) != buf_[hdr + len + 1]) {
    errors_++;
    return false;
  }
  f_.v2 = v2;
  f_.len = len;
  f_.msgid = id;
  f_.seq = v2 ? buf_[4] : buf_[2];
  f_.sysid = v2 ? buf_[5] : buf_[3];
  f_.compid = v2 ? buf_[6] : buf_[4];
  memset(f_.payload, 0, sizeof f_.payload);
  memcpy(f_.payload, buf_ + hdr, len);
  return true;
}

}  // namespace mav
