#include "mav_link.h"
#include "mavlink.h"
#include "settings.h"
#include "state.h"
#include "system.h"
#include "flashlog.h"
#include "io_core.h"
#include "pdb.h"
#include "version.h"
#include "config.h"
#include <math.h>

using proto::CommandMsg;
using proto::EventMsg;
using proto::FlightState;

namespace {
mav::Parser s_parser;
mavlink_link::RunCommand s_run = nullptr;
uint8_t s_seq = 0;

// Periodic messages: interval in flight / on the ground (ms). A ground
// station can change them with MAV_CMD_SET_MESSAGE_INTERVAL.
enum Msg : uint8_t { M_HEARTBEAT, M_SYS_STATUS, M_ATTITUDE, M_GLOBAL_POS, M_GPS_RAW, M_VFR_HUD, M_ALTITUDE,
                     M_PRESSURE, M_BATTERY, M_EXT_STATE, M_HOME, M_TIME, M_NAMED_FLOAT, M_NAMED_INT, M_COUNT };
struct Sched { uint32_t id; const char* name; uint16_t flightMs, groundMs; int32_t overrideMs; uint32_t due; };
Sched s_sched[M_COUNT] = {
  {mav::Heartbeat::ID, "heartbeat", 1000, 1000, 0, 0},
  {mav::SysStatus::ID, "sys_status", 1000, 1000, 0, 0},
  {mav::Attitude::ID, "attitude", 100, 250, 0, 0},
  {mav::GlobalPositionInt::ID, "global_position", 200, 500, 0, 0},
  {mav::GpsRawInt::ID, "gps_raw", 500, 1000, 0, 0},
  {mav::VfrHud::ID, "vfr_hud", 100, 500, 0, 0},
  {mav::Altitude::ID, "altitude", 200, 1000, 0, 0},
  {mav::ScaledPressure::ID, "pressure", 1000, 1000, 0, 0},
  {mav::BatteryStatus::ID, "battery", 2000, 2000, 0, 0},
  {mav::ExtendedSysState::ID, "ext_sys_state", 1000, 1000, 0, 0},
  {mav::HomePosition::ID, "home", 5000, 5000, 0, 0},
  {mav::SystemTime::ID, "system_time", 5000, 5000, 0, 0},
  {mav::NamedValueFloat::ID, "named_float", 500, 1000, 0, 0},
  {mav::NamedValueInt::ID, "named_int", 500, 1000, 0, 0},
};

// One-off replies, sent before periodic telemetry.
struct Ack { uint16_t cmd; uint8_t result, sys, comp; };
Ack s_acks[4];
uint8_t s_ackN = 0;
uint32_t s_requested[4];
uint8_t s_reqN = 0;
int s_paramStream = -1;                // next index of a PARAM_REQUEST_LIST stream
int s_paramOne = -1;                   // a single PARAM_VALUE reply
bool s_missionCount = false;
uint8_t s_missionType = 0, s_missionSys = 0, s_missionComp = 0;
EventMsg s_events[8];
uint8_t s_evHead = 0, s_evN = 0;
uint8_t s_namedF = 0, s_namedI = 0;

// Flow control from the radio (ELRS and SiK report free buffer space).
uint8_t s_txbuf = 100;
uint32_t s_radioMs = 0;

// Retried commands (same command, confirmation > 0) are ACKed again, not re-run.
struct LastCmd { uint16_t cmd; float p1, p2; uint8_t sys; uint8_t result; uint32_t ms; } s_last{};

bool ground() {
  auto st = R.fc.state();
  return st == FlightState::PAD || st == FlightState::LANDED || st == FlightState::CALIBRATING || st == FlightState::BOOT;
}

void pushAck(uint16_t cmd, uint8_t result, uint8_t sys, uint8_t comp) {
  if (s_ackN < 4) s_acks[s_ackN++] = {cmd, result, sys, comp};
}

void pushRequest(uint32_t id) {
  for (uint8_t i = 0; i < s_reqN; i++) if (s_requested[i] == id) return;
  if (s_reqN < 4) s_requested[s_reqN++] = id;
}

bool knownMessage(uint32_t id) {
  if (id == mav::AutopilotVersion::ID) return true;
  for (auto& s : s_sched) if (s.id == id) return true;
  return false;
}

uint8_t runProto(uint8_t cmd, int32_t arg, uint16_t key = 0) {
  CommandMsg c{cmd, key, arg, 0};
  return s_run && s_run(c) ? mav::RESULT_ACCEPTED : mav::RESULT_DENIED;
}

// MAV_CMD -> PRS-FC command. Returns a MAV_RESULT.
uint8_t command(uint16_t cmd, const float p[7], uint32_t now) {
  switch (cmd) {
    case mav::CMD_COMPONENT_ARM_DISARM: return runProto(proto::CMD_ARM, p[0] > 0.5f);
    case mav::CMD_VIDEO_START_CAPTURE: return runProto(proto::CMD_RECORD, 1);
    case mav::CMD_VIDEO_STOP_CAPTURE: return runProto(proto::CMD_RECORD, 0);
    case mav::CMD_LOGGING_START: return runProto(proto::CMD_LOG_START, 0);
    case mav::CMD_LOGGING_STOP: return runProto(proto::CMD_LOG_STOP, 0);
    case mav::CMD_USER_1: return runProto(proto::CMD_FINDME, p[0] > 0.5f);
    case mav::CMD_USER_2: return runProto(proto::CMD_ERASE_LOG, 0, (uint16_t)p[0]);
    case mav::CMD_USER_3: return runProto(proto::CMD_SIM_START, 0, (uint16_t)p[0]);
    case mav::CMD_DO_SET_RELAY: {
      int ch = (int)lroundf(p[0]) + 1;                 // relay 0 = output 1
      return runProto(proto::CMD_OUTPUT, ch | (p[1] > 0.5f ? 0x100 : 0));
    }
    case mav::CMD_PREFLIGHT_CALIBRATION:
      if (p[2] == 1) return runProto(proto::CMD_ZERO_BARO, 0);
      if (p[4] == 1 || p[4] == 4) {
        if (!ground() || R.fc.state() == FlightState::LANDED) return mav::RESULT_DENIED;
        R.fc.restartCalibration(now);
        return mav::RESULT_ACCEPTED;
      }
      return mav::RESULT_UNSUPPORTED;
    case mav::CMD_PREFLIGHT_REBOOT_SHUTDOWN:
      if (lroundf(p[0]) != 1) return mav::RESULT_UNSUPPORTED;
      return runProto(proto::CMD_REBOOT, 0, proto::DANGER_KEY);
    case mav::CMD_REQUEST_MESSAGE: {
      uint32_t id = (uint32_t)p[0];
      if (!knownMessage(id)) return mav::RESULT_UNSUPPORTED;
      pushRequest(id);
      return mav::RESULT_ACCEPTED;
    }
    case mav::CMD_REQUEST_AUTOPILOT_CAPABILITIES:
      pushRequest(mav::AutopilotVersion::ID);
      return mav::RESULT_ACCEPTED;
    case mav::CMD_SET_MESSAGE_INTERVAL: {
      uint32_t id = (uint32_t)p[0];
      for (auto& s : s_sched) {
        if (s.id != id) continue;
        float us = p[1];
        s.overrideMs = us < 0 ? -1 : us == 0 ? 0 : (int32_t)constrain(us / 1000.0f, 20.0f, 60000.0f);
        s.due = now;
        return mav::RESULT_ACCEPTED;
      }
      return mav::RESULT_UNSUPPORTED;
    }
    default: return mav::RESULT_UNSUPPORTED;
  }
}

void onCommand(uint16_t cmd, const float p[7], uint8_t confirmation, uint8_t sys, uint8_t comp, uint32_t now) {
  if (confirmation > 0 && s_last.cmd == cmd && s_last.p1 == p[0] && s_last.p2 == p[1] && s_last.sys == sys && now - s_last.ms < 5000) {
    pushAck(cmd, s_last.result, sys, comp);
    return;
  }
  uint8_t r = command(cmd, p, now);
  s_last = {cmd, p[0], p[1], sys, r, now};
  pushAck(cmd, r, sys, comp);
}

void onFrame(const mav::Frame& f, uint32_t now) {
  R.link.lastFrameMs = now;
  switch (f.msgid) {
    case mav::Heartbeat::ID: break;
    case mav::CommandLong::ID: {
      auto c = f.as<mav::CommandLong>();
      if (c.target_system && c.target_system != mavlink_link::SYSID) return;
      float p[7] = {c.param1, c.param2, c.param3, c.param4, c.param5, c.param6, c.param7};
      R.link.lastCmdMs = now;
      onCommand(c.command, p, c.confirmation, f.sysid, f.compid, now);
      break;
    }
    case mav::CommandInt::ID: {
      auto c = f.as<mav::CommandInt>();
      if (c.target_system && c.target_system != mavlink_link::SYSID) return;
      float p[7] = {c.param1, c.param2, c.param3, c.param4, (float)c.x, (float)c.y, c.z};
      R.link.lastCmdMs = now;
      onCommand(c.command, p, 0, f.sysid, f.compid, now);
      break;
    }
    case mav::ParamRequestList::ID:
      s_paramStream = 0;
      break;
    case mav::ParamRequestRead::ID: {
      auto r = f.as<mav::ParamRequestRead>();
      char name[17] = {0};
      memcpy(name, r.param_id, 16);
      s_paramOne = r.param_index >= 0 ? r.param_index : settings::paramIndex(name);
      break;
    }
    case mav::ParamSet::ID: {
      auto ps = f.as<mav::ParamSet>();
      if (ps.target_system && ps.target_system != mavlink_link::SYSID) return;
      char name[17] = {0};
      memcpy(name, ps.param_id, 16);
      int i = settings::paramIndex(name);
      if (i < 0) return;
      char err[64];
      if (!settings::paramSet(i, ps.param_value, err, sizeof err)) {
        EventMsg e{};
        e.t_ms = now;
        e.severity = proto::SEV_WARN;
        e.code = proto::EV_INFO;
        snprintf(e.text, sizeof e.text, "%s: %s", name, err);
        mavlink_link::queueEvent(e);
      }
      s_paramOne = i;                                      // reply with the value now in force
      break;
    }
    case mav::MissionRequestList::ID: {
      auto m = f.as<mav::MissionRequestList>();
      s_missionCount = true;
      s_missionType = m.mission_type;
      s_missionSys = f.sysid;
      s_missionComp = f.compid;
      break;
    }
    case mav::RcChannelsOverride::ID: {
      auto rc = f.as<mav::RcChannelsOverride>();
      const uint16_t v[16] = {rc.chan1_raw, rc.chan2_raw, rc.chan3_raw, rc.chan4_raw, rc.chan5_raw, rc.chan6_raw,
                              rc.chan7_raw, rc.chan8_raw, rc.chan9_raw, rc.chan10_raw, rc.chan11_raw, rc.chan12_raw,
                              rc.chan13_raw, rc.chan14_raw, rc.chan15_raw, rc.chan16_raw};
      for (int i = 0; i < 16; i++)
        if (v[i] >= 800 && v[i] <= 2200) R.link.rc[i] = v[i];   // 0 / 65535 / 65534 mean "no value"
      R.link.lastRcMs = now;
      break;
    }
    case mav::RadioStatus::ID: {
      auto rs = f.as<mav::RadioStatus>();
      s_txbuf = rs.txbuf;
      s_radioMs = now;
      R.link.lastStatsMs = now;
      R.link.lastRadioMs = now;
      // SiK reports RSSI on its own 0-255 scale (with noise figures); ELRS
      // reports the uplink RSSI as positive dBm.
      if (rs.noise || rs.remnoise) {
        R.link.rssiDbm = (int8_t)constrain(rs.rssi / 1.9f - 127, -127, 0);
        R.link.downRssiDbm = (int8_t)constrain(rs.remrssi / 1.9f - 127, -127, 0);
      } else {
        R.link.rssiDbm = (int8_t)-constrain((int)rs.rssi, 0, 127);
        R.link.downRssiDbm = (int8_t)-constrain((int)rs.remrssi, 0, 127);
      }
      R.link.lq = 100;
      break;
    }
    default: break;
  }
}

uint8_t sysState() {
  switch (R.fc.state()) {
    case FlightState::BOOT: return mav::STATE_BOOT;
    case FlightState::CALIBRATING: return mav::STATE_CALIBRATING;
    case FlightState::PAD: case FlightState::LANDED: return mav::STATE_STANDBY;
    default: return mav::STATE_ACTIVE;
  }
}

uint32_t sensorBits() {
  uint32_t b = mav::SENSOR_BATTERY;
  if (R.imuOk) b |= mav::SENSOR_GYRO | mav::SENSOR_ACCEL;
  if (R.baroOk) b |= mav::SENSOR_ABS_PRESSURE;
  if (R.gps.present) b |= mav::SENSOR_GPS;
  if (R.flashOk) b |= mav::SENSOR_LOGGING;
  if (millis() - R.link.lastRcMs < 2000) b |= mav::SENSOR_RC_RECEIVER;
  return b;
}

int8_t batteryPct() {
  if (!R.power.cells) return -1;
  float c = R.power.vbat / R.power.cells;
  return (int8_t)constrain((c - 3.3f) / (4.2f - 3.3f) * 100, 0, 100);
}

void flightSwVersion(uint32_t& v) {
  unsigned a = 0, b = 0, c = 0;
  sscanf(PRS_VERSION, "%u.%u.%u", &a, &b, &c);
  bool release = !strchr(PRS_VERSION, '-');
  v = (a & 0xFF) << 24 | (b & 0xFF) << 16 | (c & 0xFF) << 8 | (release ? 255 : 0);
}

template <class M>
size_t emit(uint8_t* out, const M& m) { return mav::pack(out, s_seq++, mavlink_link::SYSID, mavlink_link::COMPID, m); }

size_t build(uint32_t id, uint8_t* out, uint32_t now) {
  const FlightComputer& fc = R.fc;
  const GpsState& g = R.gps;
  switch (id) {
    case mav::Heartbeat::ID: {
      mav::Heartbeat m{};
      m.type = mav::TYPE_ROCKET;
      m.autopilot = mav::AUTOPILOT_GENERIC;
      m.base_mode = mav::MODE_FLAG_CUSTOM | (R.armed ? mav::MODE_FLAG_SAFETY_ARMED : 0);
      m.custom_mode = (uint32_t)fc.state();
      m.system_status = sysState();
      m.mavlink_version = 3;
      return emit(out, m);
    }
    case mav::SysStatus::ID: {
      mav::SysStatus m{};
      uint32_t bits = sensorBits();
      m.onboard_control_sensors_present = m.onboard_control_sensors_enabled = bits;
      m.onboard_control_sensors_health = bits & ~(R.power.low ? mav::SENSOR_BATTERY : 0) & ~(g.fix ? 0 : mav::SENSOR_GPS);
      m.load = R.cpuPct * 10;
      m.voltage_battery = (uint16_t)constrain(R.power.vbat * 1000, 0, 65535);
      m.current_battery = PDB_ENABLED ? -1 : (int16_t)constrain(R.power.current * 100, -32768, 32767);
      m.battery_remaining = batteryPct();
      m.errors_count1 = R.errorCount;
      return emit(out, m);
    }
    case mav::Attitude::ID: {
      mav::Attitude m{};
      m.time_boot_ms = now;
      float r, p, y;
      fc.ahrs().euler(r, p, y);
      m.roll = r;
      m.pitch = p;
      m.yaw = y;
      m.rollspeed = fc.lastGyro[0];
      m.pitchspeed = fc.lastGyro[1];
      m.yawspeed = fc.lastGyro[2];
      return emit(out, m);
    }
    case mav::GlobalPositionInt::ID: {
      mav::GlobalPositionInt m{};
      m.time_boot_ms = now;
      m.lat = g.latE7;
      m.lon = g.lonE7;
      m.alt = g.altMslCm * 10;
      m.relative_alt = (int32_t)(fc.altM() * 1000);
      float hdg = g.headingCdeg / 100.0f * 0.0174533f, spd = g.speedCms;
      m.vx = (int16_t)(spd * cosf(hdg));
      m.vy = (int16_t)(spd * sinf(hdg));
      m.vz = (int16_t)constrain(-fc.velMs() * 100, -32768, 32767);
      m.hdg = g.fix ? g.headingCdeg : UINT16_MAX;
      return emit(out, m);
    }
    case mav::GpsRawInt::ID: {
      mav::GpsRawInt m{};
      m.time_usec = g.unixTime ? (uint64_t)g.unixTime * 1000000ULL : 0;
      m.fix_type = !g.present ? 0 : !g.fix ? mav::FIX_NONE : g.fixType >= 3 ? mav::FIX_3D : mav::FIX_2D;
      m.lat = g.latE7;
      m.lon = g.lonE7;
      m.alt = g.altMslCm * 10;
      m.eph = g.hdopX10 >= 999 ? UINT16_MAX : g.hdopX10 * 10;
      m.epv = UINT16_MAX;
      m.vel = g.speedCms;
      m.cog = g.fix ? g.headingCdeg : UINT16_MAX;
      m.satellites_visible = g.sats;
      return emit(out, m);
    }
    case mav::VfrHud::ID: {
      mav::VfrHud m{};
      m.airspeed = fabsf(fc.velMs());
      m.groundspeed = g.speedCms / 100.0f;
      m.heading = (int16_t)(g.headingCdeg / 100);
      m.alt = fc.altM();
      m.climb = fc.velMs();
      return emit(out, m);
    }
    case mav::Altitude::ID: {
      mav::Altitude m{};
      m.time_usec = (uint64_t)micros();
      m.altitude_monotonic = m.altitude_local = m.altitude_relative = m.bottom_clearance = fc.altM();
      m.altitude_amsl = g.fix ? g.altMslCm / 100.0f : NAN;
      m.altitude_terrain = NAN;
      return emit(out, m);
    }
    case mav::ScaledPressure::ID: {
      mav::ScaledPressure m{};
      m.time_boot_ms = now;
      m.press_abs = fc.pressurePa() / 100.0f;
      m.temperature = (int16_t)(fc.baroTempC() * 100);
      return emit(out, m);
    }
    case mav::BatteryStatus::ID: {
      mav::BatteryStatus m{};
      m.type = 1;                                      // LiPo
      m.temperature = INT16_MAX;
      for (int i = 0; i < 10; i++) m.voltages[i] = UINT16_MAX;
      m.voltages[0] = (uint16_t)constrain(R.power.vbat * 1000, 0, 65534);
      m.current_battery = -1;
      m.current_consumed = -1;
      m.energy_consumed = -1;
      m.battery_remaining = batteryPct();
      return emit(out, m);
    }
    case mav::ExtendedSysState::ID: {
      mav::ExtendedSysState m{};
      switch (fc.state()) {
        case FlightState::BOOST: m.landed_state = mav::LANDED_TAKEOFF; break;
        case FlightState::COAST: m.landed_state = mav::LANDED_IN_AIR; break;
        case FlightState::DESCENT: m.landed_state = mav::LANDED_LANDING; break;
        case FlightState::PAD: case FlightState::LANDED: m.landed_state = mav::LANDED_ON_GROUND; break;
        default: m.landed_state = mav::LANDED_UNDEFINED;
      }
      return emit(out, m);
    }
    case mav::HomePosition::ID: {
      if (!R.padPosSet) return 0;
      mav::HomePosition m{};
      m.latitude = R.padLatE7;
      m.longitude = R.padLonE7;
      m.q[0] = 1;
      return emit(out, m);
    }
    case mav::SystemTime::ID: {
      mav::SystemTime m{};
      m.time_unix_usec = g.unixTime ? (uint64_t)g.unixTime * 1000000ULL : 0;
      m.time_boot_ms = now;
      return emit(out, m);
    }
    case mav::NamedValueFloat::ID: {
      mav::NamedValueFloat m{};
      m.time_boot_ms = now;
      static const char* const names[] = {"MAXALT", "MAXVEL", "MAXACC", "PADDIST"};
      const float vals[] = {fc.maxAltM(), fc.maxVelMs(), fc.maxAccG(), R.padDistM};
      uint8_t i = s_namedF++ % 4;
      strncpy(m.name, names[i], sizeof m.name);
      m.value = vals[i];
      return emit(out, m);
    }
    case mav::NamedValueInt::ID: {
      mav::NamedValueInt m{};
      m.time_boot_ms = now;
      static const char* const names[] = {"PHASE", "LOGPCT", "REC", "OUTPUTS", "FLAGS"};
      const int32_t vals[] = {(int32_t)fc.state(), flashlog::usedPercent(), io::recording(), PDB_ENABLED ? pdb::mask() : 0, R.flags()};
      uint8_t i = s_namedI++ % 5;
      strncpy(m.name, names[i], sizeof m.name);
      m.value = vals[i];
      return emit(out, m);
    }
    case mav::AutopilotVersion::ID: {
      mav::AutopilotVersion m{};
      m.capabilities = mav::CAP_MAVLINK2 | mav::CAP_PARAM_FLOAT | mav::CAP_COMMAND_INT;
      uint32_t v;
      flightSwVersion(v);
      m.flight_sw_version = v;
      m.uid = sys::uniqueId();
      return emit(out, m);
    }
  }
  return 0;
}

size_t paramValue(uint8_t* out, int i) {
  mav::ParamValue m{};
  strncpy(m.param_id, settings::paramName(i), sizeof m.param_id);
  m.param_value = settings::paramGet(i);
  m.param_type = mav::PARAM_REAL32;
  m.param_count = settings::paramCount();
  m.param_index = i;
  return emit(out, m);
}
}  // namespace

namespace mavlink_link {

void begin(RunCommand run) { s_run = run; }

void rx(uint8_t b, uint32_t now) {
  if (s_parser.push(b)) onFrame(s_parser.frame(), now);
}

uint32_t errors() { return s_parser.errors(); }

float budgetScale() {
  if (millis() - s_radioMs > 5000) return 1.0f;
  return s_txbuf >= 50 ? 1.0f : s_txbuf >= 25 ? 0.5f : 0.1f;
}

void queueEvent(const EventMsg& e) {
  uint8_t i;
  if (s_evN < 8) i = (s_evHead + s_evN++) % 8;
  else { i = s_evHead; s_evHead = (s_evHead + 1) % 8; }   // full: drop the oldest
  s_events[i] = e;
}

size_t next(uint8_t* out, size_t cap, float budget, uint32_t now, const char*& kind) {
  if (cap < mav::MAX_FRAME) return 0;
  size_t n = 0;
  // Replies first: a ground station waits for them.
  if (s_ackN) {
    if (budget < 22) return 0;
    Ack a = s_acks[0];
    memmove(s_acks, s_acks + 1, --s_ackN * sizeof(Ack));
    mav::CommandAck m{};
    m.command = a.cmd;
    m.result = a.result;
    m.target_system = a.sys;
    m.target_component = a.comp;
    kind = "command_ack";
    return emit(out, m);
  }
  if (s_paramOne >= 0 || s_paramStream >= 0) {
    if (budget < 37) return 0;
    int i = s_paramOne >= 0 ? s_paramOne : s_paramStream;
    if (s_paramOne >= 0) s_paramOne = -1;
    else if (++s_paramStream >= settings::paramCount()) s_paramStream = -1;
    if (i >= settings::paramCount()) return 0;
    kind = "param_value";
    return paramValue(out, i);
  }
  if (s_missionCount) {
    if (budget < 21) return 0;
    s_missionCount = false;
    mav::MissionCount m{};
    m.target_system = s_missionSys;
    m.target_component = s_missionComp;
    m.mission_type = s_missionType;
    kind = "mission_count";
    return emit(out, m);
  }
  if (s_reqN) {
    uint32_t id = s_requested[0];
    n = build(id, out, now);
    if (n > budget) return 0;
    memmove(s_requested, s_requested + 1, --s_reqN * sizeof(uint32_t));
    kind = "requested";
    if (n) return n;
  }
  if (s_evN) {
    if (budget < 63) return 0;
    const EventMsg& e = s_events[s_evHead];
    mav::Statustext m{};
    m.severity = e.severity == proto::SEV_CRIT ? mav::SEV_CRITICAL : e.severity == proto::SEV_WARN ? mav::SEV_WARNING : mav::SEV_INFO;
    strncpy(m.text, e.text, sizeof m.text);
    s_evHead = (s_evHead + 1) % 8;
    s_evN--;
    kind = "statustext";
    return emit(out, m);
  }
  // Periodic telemetry: the most overdue message.
  bool flight = R.fc.inFlight();
  int best = -1;
  int32_t lateBest = 0;
  for (int i = 0; i < M_COUNT; i++) {
    Sched& s = s_sched[i];
    if (s.overrideMs < 0) continue;
    int32_t late = (int32_t)(now - s.due);
    if (late >= 0 && (best < 0 || late > lateBest)) { best = i; lateBest = late; }
  }
  if (best < 0) return 0;
  Sched& s = s_sched[best];
  // Worst-case size check before building (HEARTBEAT 21 B ... BATTERY_STATUS 66 B).
  if (budget < 70) return 0;
  n = build(s.id, out, now);
  uint32_t every = s.overrideMs > 0 ? (uint32_t)s.overrideMs : flight ? s.flightMs : s.groundMs;
  s.due = now + every;
  kind = s.name;
  return n;
}

}  // namespace mavlink_link
