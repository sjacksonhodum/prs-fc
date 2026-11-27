#include "lora_cmd.h"

static uint8_t crc8DvbS2(uint8_t crc, uint8_t b) {
  crc ^= b;
  for (int i = 0; i < 8; i++) crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0xD5) : (uint8_t)(crc << 1);
  return crc;
}

bool loraDecodeCommand(const uint8_t* buf, uint8_t len, uint8_t key, GsCommand& out) {
  static int16_t lastSeq = -1;
  if (len != 6 || buf[0] != 0x4B) return false;
  uint8_t crc = 0;
  for (int i = 0; i < 5; i++) crc = crc8DvbS2(crc, buf[i]);
  if (crc != buf[5] || buf[4] != key) return false;
  if (buf[2] < 1 || buf[2] > 11) return false;  // only the listed, non-arming commands
  if (buf[1] == lastSeq) return false;
  lastSeq = buf[1];
  out = {(GsCmd)buf[2], buf[3], buf[1]};
  return true;
}
