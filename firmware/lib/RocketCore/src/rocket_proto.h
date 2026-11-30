// ProjectRocketship-3 custom telemetry protocol.
//
// Carried inside CRSF frames of type 0x80 (which ExpressLRS forwards from the
// flight controller to the handset/TX module). The first payload byte is our
// sub-type. All multi-byte fields are LITTLE-endian.
//
// Mirror of this file in Python: ground/rocket_protocol.py  (keep in sync!)
//
// Ground -> rocket commands travel inside a CRSF MSP_WRITE (0x7C) extended
// frame so that ExpressLRS will pass them up-link (it relays MSP frames from
// the handset to the flight controller). In ELRS "Airport" mode the same
// bytes simply go straight through.
#pragma once
#include <stdint.h>
#include <stddef.h>

namespace proto {

constexpr uint8_t VERSION = 1;

// Sub-types inside CRSF 0x80 frames
constexpr uint8_t SUB_FAST   = 0x46;  // 'F'  flight dynamics, high rate
constexpr uint8_t SUB_STATUS = 0x53;  // 'S'  GPS / maxima / health, lower rate
constexpr uint8_t SUB_EVENT  = 0x45;  // 'E'  text event (apogee, errors, acks)
constexpr uint8_t SUB_RADIO  = 0x4C;  // 'L'  rocket LoRa radio -> FC: budget + uplink stats (RadioStatus)

// MSP command id used for our uplink commands (unused by Betaflight)
constexpr uint8_t MSP_ROCKET_CMD = 250;

enum class FlightState : uint8_t {
    BOOT        = 0,
    CALIBRATING = 1,
    PAD         = 2,   // calibrated, waiting for launch (armed or disarmed)
    BOOST       = 3,   // motor burning
    COAST       = 4,   // burnout -> apogee
    DESCENT     = 5,   // apogee -> landing
    LANDED      = 6,
};

static inline const char* stateName(FlightState s) {
    switch (s) {
    case FlightState::BOOT: return "BOOT";
    case FlightState::CALIBRATING: return "CALIB";
    case FlightState::PAD: return "PAD";
    case FlightState::BOOST: return "BOOST";
    case FlightState::COAST: return "COAST";
    case FlightState::DESCENT: return "DESCENT";
    case FlightState::LANDED: return "LANDED";
    }
    return "?";
}

// Status flag bits (uint16)
enum StatusFlag : uint16_t {
    F_IMU_OK        = 1u << 0,
    F_BARO_OK       = 1u << 1,
    F_GPS_PRESENT   = 1u << 2,
    F_GPS_FIX       = 1u << 3,
    F_FLASH_OK      = 1u << 4,
    F_LOGGING       = 1u << 5,
    F_LOG_FULL      = 1u << 6,
    F_LINK          = 1u << 7,   // receiving frames from RX / ground recently
    F_ARMED         = 1u << 8,
    F_ACCEL_SAT     = 1u << 9,
    F_LOW_BATT      = 1u << 10,
    F_WARM_RESTART  = 1u << 11,  // rebooted mid-flight and recovered
    F_PAD_POS_SET   = 1u << 12,
    F_OSD_LINK      = 1u << 13,  // DJI air unit is talking to us
    F_FINDME        = 1u << 14,  // recovery buzzer active
    F_SIM           = 1u << 15,  // data is SIMULATED (bench test)
};

enum ResetReason : uint8_t {
    RST_POWER_ON = 0,
    RST_PIN      = 1,
    RST_BROWNOUT = 2,
    RST_WATCHDOG = 3,
    RST_SOFTWARE = 4,
    RST_OTHER    = 5,
};

enum EventSeverity : uint8_t { SEV_INFO = 0, SEV_WARN = 1, SEV_CRIT = 2 };

enum EventCode : uint8_t {
    EV_BOOT           = 1,
    EV_CALIBRATED     = 2,
    EV_LAUNCH         = 3,
    EV_BURNOUT        = 4,
    EV_APOGEE         = 5,
    EV_LANDED         = 6,
    EV_FALSE_LAUNCH   = 7,
    EV_SENSOR_FAIL    = 8,
    EV_SENSOR_RECOVER = 9,
    EV_LOG_FULL       = 10,
    EV_WARM_RESTART   = 11,
    EV_CMD_ACK        = 12,
    EV_CMD_REJECT     = 13,
    EV_GPS_FIX        = 14,
    EV_GPS_LOST       = 15,
    EV_LOW_BATT       = 16,
    EV_ARMED          = 17,
    EV_DISARMED       = 18,
    EV_INFO           = 19,
};

// Commands (ground -> rocket)
enum Command : uint8_t {
    CMD_PING        = 1,   // no-op, proves uplink works (always ACKed)
    CMD_ZERO_BARO   = 2,   // re-zero altitude (PAD only)
    CMD_LOG_START   = 3,   // force high-rate logging on
    CMD_LOG_STOP    = 4,   // stop forced logging (auto logging still runs)
    CMD_FINDME      = 5,   // arg 1 = recovery buzzer on, 0 = off
    CMD_ERASE_LOG   = 6,   // needs key, PAD/LANDED only
    CMD_REBOOT      = 7,   // needs key, PAD/LANDED only
    CMD_ARM         = 8,   // arg 1 = arm launch detection, 0 = disarm (PAD only)
    CMD_SIM_START   = 9,   // needs key, PAD only: run simulated flight (bench test)
    CMD_RECORD      = 10,  // arg 1 = start recording (DVR / air unit), 0 = stop
    CMD_OUTPUT      = 11,  // power board output: arg = channel (1..5) | 0x100 for on
};
constexpr uint16_t DANGER_KEY = 0x5AFE;   // required for erase / reboot / sim

// ------------------------------------------------------------------ payloads
// Sizes include the sub-type byte.

struct FastTelemetry {           // SUB_FAST
    uint8_t  seq;
    uint32_t t_ms;               // ms since boot
    uint8_t  state;              // FlightState
    uint16_t flags;              // StatusFlag bits
    int32_t  alt_cm;             // filtered altitude above pad
    int16_t  vel_dms;            // vertical velocity, 0.1 m/s
    int16_t  acc_mg[3];          // body-frame specific force, milli-g
    int16_t  gyro_ddps[3];       // body rates, 0.1 deg/s
    uint32_t pressure_pa;
    uint16_t tilt_cdeg;          // angle of rocket axis from vertical, 0.01 deg
    uint16_t vbat_mv;
    int16_t  vacc_mg;            // earth-vertical acceleration (gravity removed), milli-g
    int16_t  quat[4];            // orientation w,x,y,z (body->earth), x10000
};
constexpr size_t FAST_SIZE = 1 + 1 + 4 + 1 + 2 + 4 + 2 + 6 + 6 + 4 + 2 + 2 + 2 + 8;   // 45

struct StatusTelemetry {         // SUB_STATUS
    uint8_t  seq;
    uint32_t t_ms;
    int32_t  lat_e7;
    int32_t  lon_e7;
    int32_t  gps_alt_dm;         // MSL, 0.1 m
    uint16_t gspeed_cms;
    uint16_t heading_cdeg;
    uint8_t  sats;
    uint8_t  fix_type;           // 0 none, 2 2D, 3 3D
    uint8_t  hdop_x10;
    int32_t  max_alt_cm;
    int16_t  max_vel_dms;
    uint16_t max_acc_mg;
    int16_t  baro_temp_cdeg;
    int16_t  current_ca;         // 0.01 A
    uint16_t used_mah;
    uint8_t  flash_pct;          // log space used
    int8_t   rssi_dbm;           // uplink RSSI seen by rocket RX (negative)
    uint8_t  lq;                 // uplink link quality %
    uint8_t  reset_reason;       // ResetReason
    uint8_t  error_count;        // saturating count of sensor faults since boot
    uint16_t pad_dist_m;         // distance from pad GPS position
    uint16_t pad_bearing_deg;    // bearing pad -> rocket
    uint32_t gps_unix;           // UTC seconds (0 if unknown)
    uint16_t apogee_time_ds;     // launch->apogee, 0.1 s (0 = not yet)
    uint16_t flight_time_ds;     // since launch, 0.1 s
    uint8_t  io;                 // bit 0 recording, bits 1..5 power board CH1..CH5 on
};
constexpr size_t STATUS_SIZE_V1 = 56;   // before `io` (still decoded, io = 0)
constexpr size_t STATUS_SIZE = 1 + 1 + 4 + 4 + 4 + 4 + 2 + 2 + 1 + 1 + 1 + 4 + 2 + 2 + 2 + 2 + 2 + 1 + 1 + 1 + 1 + 1 + 2 + 2 + 4 + 2 + 2 + 1;  // 57

constexpr size_t EVENT_TEXT_LEN = 32;
struct EventMsg {                // SUB_EVENT
    uint8_t  seq;
    uint32_t t_ms;
    uint8_t  severity;
    uint8_t  code;
    int32_t  value;
    char     text[EVENT_TEXT_LEN + 1];
};

struct CommandMsg {
    uint8_t  cmd;
    uint16_t key;
    int32_t  arg;
    uint8_t  seq;
};

// Sent by the rocket-side LoRa radio (Heltec, lora/) to the FC a few times a
// second, inside a CRSF 0x80 frame. The FC paces its telemetry to `budget_bps`.
struct RadioStatus {             // SUB_RADIO
    uint16_t budget_bps;         // bytes/s the radio can carry with its settings
    int8_t   gnd_rssi_dbm;       // ground station as heard by the rocket
    int8_t   gnd_snr_db;
    uint8_t  up_lq;              // % of ground heartbeats heard (last ~10 s)
    uint8_t  flags;              // bit0 radio OK
};
constexpr size_t RADIO_SIZE = 1 + 2 + 1 + 1 + 1 + 1;   // 7

// Encode into a buffer (payload of a CRSF 0x80 frame). Returns bytes written.
size_t encodeFast(const FastTelemetry& t, uint8_t* out, size_t cap);
size_t encodeStatus(const StatusTelemetry& t, uint8_t* out, size_t cap);
size_t encodeEvent(const EventMsg& e, uint8_t* out, size_t cap);

bool decodeFast(const uint8_t* p, size_t n, FastTelemetry& t);
bool decodeStatus(const uint8_t* p, size_t n, StatusTelemetry& t);
bool decodeEvent(const uint8_t* p, size_t n, EventMsg& e);
size_t encodeRadio(const RadioStatus& r, uint8_t* out, size_t cap);
bool decodeRadio(const uint8_t* p, size_t n, RadioStatus& r);

// Commands: build a full CRSF frame (MSP_WRITE wrapper). Returns frame size.
size_t buildCommandFrame(const CommandMsg& c, uint8_t* out, size_t cap);
// Parse a received CRSF frame (type + payload as given by crsf::Parser).
bool parseCommandFrame(uint8_t type, const uint8_t* payload, size_t n, CommandMsg& c);

}  // namespace proto
