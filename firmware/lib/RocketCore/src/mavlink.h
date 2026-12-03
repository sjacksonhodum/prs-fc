// MAVLink 2 framing (sends v2, reads v1 and v2), with the message structs from
// mavlink_msgs.h. Hardware independent; tested on the PC against pymavlink.
//
// v2 frame: FD len incompat compat seq sysid compid msgid[3] payload crc[2]
// v1 frame: FE len seq sysid compid msgid payload crc[2]
// crc = X.25 over everything after the magic byte, then the message's CRC_EXTRA.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include "mavlink_msgs.h"

namespace mav {

constexpr uint8_t MAGIC_V2 = 0xFD, MAGIC_V1 = 0xFE;
constexpr size_t MAX_FRAME = 10 + 255 + 2 + 13;   // header, payload, crc, signature

// Enum values PRS-FC uses (MAVLink common).
enum : uint8_t { TYPE_ROCKET = 9, TYPE_GCS = 6, AUTOPILOT_GENERIC = 0, AUTOPILOT_INVALID = 8 };
enum : uint8_t { STATE_BOOT = 1, STATE_CALIBRATING = 2, STATE_STANDBY = 3, STATE_ACTIVE = 4, STATE_CRITICAL = 5 };
enum : uint8_t { MODE_FLAG_CUSTOM = 1, MODE_FLAG_SAFETY_ARMED = 128 };
enum : uint8_t { LANDED_UNDEFINED = 0, LANDED_ON_GROUND = 1, LANDED_IN_AIR = 2, LANDED_TAKEOFF = 3, LANDED_LANDING = 4 };
enum : uint8_t { SEV_EMERGENCY = 0, SEV_ALERT = 1, SEV_CRITICAL = 2, SEV_ERROR = 3, SEV_WARNING = 4, SEV_NOTICE = 5, SEV_INFO = 6, SEV_DEBUG = 7 };
enum : uint8_t { RESULT_ACCEPTED = 0, RESULT_TEMP_REJECTED = 1, RESULT_DENIED = 2, RESULT_UNSUPPORTED = 3, RESULT_FAILED = 4 };
enum : uint8_t { FIX_NONE = 1, FIX_2D = 2, FIX_3D = 3 };
enum : uint8_t { PARAM_UINT8 = 1, PARAM_UINT16 = 3, PARAM_UINT32 = 5, PARAM_INT32 = 6, PARAM_REAL32 = 9 };
// MAV_CMD values
enum : uint16_t {
  CMD_DO_SET_RELAY = 181, CMD_PREFLIGHT_CALIBRATION = 241, CMD_PREFLIGHT_REBOOT_SHUTDOWN = 246,
  CMD_COMPONENT_ARM_DISARM = 400, CMD_SET_MESSAGE_INTERVAL = 511, CMD_REQUEST_MESSAGE = 512,
  CMD_REQUEST_AUTOPILOT_CAPABILITIES = 520, CMD_VIDEO_START_CAPTURE = 2500, CMD_VIDEO_STOP_CAPTURE = 2501,
  CMD_LOGGING_START = 2510, CMD_LOGGING_STOP = 2511,
  CMD_USER_1 = 31010, CMD_USER_2 = 31011, CMD_USER_3 = 31012,   // PRS-FC: locator beeper, erase log, sim flight
};
// MAV_SYS_STATUS_SENSOR bits
enum : uint32_t {
  SENSOR_GYRO = 1, SENSOR_ACCEL = 2, SENSOR_MAG = 4, SENSOR_ABS_PRESSURE = 8, SENSOR_GPS = 32,
  SENSOR_RC_RECEIVER = 1u << 16, SENSOR_LOGGING = 1u << 24, SENSOR_BATTERY = 1u << 25,
};
enum : uint64_t { CAP_PARAM_FLOAT = 2, CAP_COMMAND_INT = 8, CAP_MAVLINK2 = 8192 };

uint16_t crcAccumulate(uint8_t b, uint16_t crc);
uint16_t crc(const uint8_t* p, size_t n, uint16_t crc = 0xFFFF);

// Encodes a v2 frame (trailing zero bytes of the payload dropped). Returns its length.
size_t encode(uint8_t* out, uint8_t seq, uint8_t sys, uint8_t comp, uint32_t id, uint8_t crcExtra,
              const void* payload, uint8_t len);

template <class M>
size_t pack(uint8_t* out, uint8_t seq, uint8_t sys, uint8_t comp, const M& msg) {
  return encode(out, seq, sys, comp, M::ID, M::CRC_EXTRA, &msg, M::LEN);
}

struct Frame {
  uint32_t msgid;
  uint8_t sysid, compid, seq, len;
  bool v2;
  uint8_t payload[255];   // zero-padded past len

  // Copies the payload into a message struct (truncated v2 payloads are zero-filled).
  template <class M>
  M as() const {
    M m;
    memset(&m, 0, sizeof m);
    memcpy(&m, payload, len < sizeof m ? len : sizeof m);
    return m;
  }
};

// Byte-at-a-time parser. Frames with a bad CRC or an unknown message id are
// dropped (unknown ids can't be checked).
class Parser {
 public:
  bool push(uint8_t b);           // true when frame() holds a new frame
  const Frame& frame() const { return f_; }
  uint32_t errors() const { return errors_; }
  void reset() { st_ = 0; }

 private:
  Frame f_{};
  uint8_t buf_[MAX_FRAME];
  size_t n_ = 0, need_ = 0;
  uint8_t st_ = 0;
  uint32_t errors_ = 0;
  bool finish();
};

}  // namespace mav
