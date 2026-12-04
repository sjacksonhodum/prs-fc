// MSP v2 server for the web configurator. See msp_host.h and docs/PROTOCOL.md.
//
//   '$' 'X' <dir> <flag u8> <cmd u16le> <size u16le> <payload> <crc8 DVB-S2>
//
// CONFIG_GET reports what the board really runs. CONFIG_SET / SAVE accept the
// sections and keys listed in FC_INFO (writableSections / writableKeys, see
// settings.cpp); other sections are compiled in and answer with an error.
#include "msp_host.h"
#include "prs_board.h"
#include "version.h"
#include "settings.h"
#include "vtx.h"
#include "logindex.h"
#include "boardcfg.h"
#include "config.h"
#include "state.h"
#include "system.h"
#include "imu.h"
#include "gps.h"
#include "osd.h"
#include "osd_screens.h"
#include "link.h"
#include "flashlog.h"
#include "logger.h"
#include "logrec.h"
#include "console.h"
#include "io_core.h"
#include "json_util.h"
#include "pdb.h"
#include "osd.h"
#include <string.h>

using namespace proto;

// The board config changed: the drivers pick up new pins at the next boot.
static bool s_boardChanged = false;

namespace {

// Command ids (web/src/shared/constants.js CMD)
enum : uint16_t {
  FC_INFO = 0x5001, TELEMETRY = 0x5002, STREAM_SET = 0x5003, GPS_SV = 0x5004, STATUS = 0x5005,
  DOWNLINK = 0x5006, CONFIG_GET = 0x5010, CONFIG_SET = 0x5011, CONFIG_SAVE = 0x5012,
  CONFIG_DEFAULTS = 0x5013, COMMAND = 0x5020, EVENT = 0x5021, LOG_LIST = 0x5030, LOG_READ = 0x5031,
  LOG_ERASE = 0x5032, CLI = 0x5040, REBOOT = 0x5050, OSD_FONT_WRITE = 0x5060, RADIO_PT = 0x5070, RADIO_BRIDGE = 0x5071, SIM = 0x50F0,
};

constexpr const char* API_VERSION = "1.0";
constexpr size_t TELEMETRY_SIZE = 220;     // web/src/shared/telemetry.js
constexpr size_t RX_MAX = 6144;            // larger requests are drained and refused
constexpr uint32_t ACTIVE_MS = 3000;

// Configurator phase indices (constants.js PHASES)
enum : uint8_t { PH_W_SAFE, PH_W_PAD, PH_W_BOOST, PH_W_COAST, PH_W_APOGEE, PH_W_DROGUE, PH_W_MAIN, PH_W_LANDED };

uint8_t crc8(uint8_t crc, uint8_t b) {
  crc ^= b;
  for (int i = 0; i < 8; i++) crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0xD5) : (uint8_t)(crc << 1);
  return crc;
}

// Request parser
enum St : uint8_t { S_IDLE, S_X, S_DIR, S_FLAG, S_CMD0, S_CMD1, S_LEN0, S_LEN1, S_DATA, S_CRC };
St s_st = S_IDLE;
uint8_t s_crc = 0;
uint16_t s_cmd = 0, s_len = 0, s_pos = 0;
uint8_t s_rx[RX_MAX + 1];
uint32_t s_lastRxMs = 0;

uint16_t s_streamHz = 0;
uint32_t s_lastStreamMs = 0;

char s_json[8192];

// Bounded print sink for CLI output.
class BufPrint : public Print {
 public:
  BufPrint(char* b, size_t cap) : b_(b), cap_(cap) {}
  size_t write(uint8_t c) override {
    if (n_ + 1 < cap_) { b_[n_++] = (char)c; b_[n_] = 0; }
    return 1;
  }
  size_t n() const { return n_; }
 private:
  char* b_;
  size_t cap_, n_ = 0;
};

// Reply writer
// Write all of it, but only as much as the USB queue has room for at a time:
// a full queue makes the core drop the rest after USB_CDC_TRANSMIT_TIMEOUT,
// which corrupted big replies (4 KB log chunks) when the host was a bit late.
static bool writeAll(const uint8_t* p, size_t n) {
  uint32_t t0 = millis();
  while (n) {
    int room = Serial.availableForWrite();
    if (room <= 0) {
      if (millis() - t0 > 1000) return false;       // host stopped reading
      sys::watchdogKick();
      continue;
    }
    size_t k = n < (size_t)room ? n : (size_t)room;
    size_t w = Serial.write(p, k);
    p += w;
    n -= w;
    if (w) t0 = millis();
  }
  return true;
}

void reply(uint16_t cmd, const uint8_t* p, size_t n, bool error = false) {
  if (n > 0xFFFF) n = 0xFFFF;
  uint8_t h[8] = {'$', 'X', (uint8_t)(error ? '!' : '>'), 0, (uint8_t)(cmd & 0xFF), (uint8_t)(cmd >> 8),
                  (uint8_t)(n & 0xFF), (uint8_t)(n >> 8)};
  uint8_t c = 0;
  for (int i = 3; i < 8; i++) c = crc8(c, h[i]);
  for (size_t i = 0; i < n; i++) c = crc8(c, p[i]);
  if (!writeAll(h, 8)) return;
  if (n && !writeAll(p, n)) return;
  writeAll(&c, 1);
}
void replyText(uint16_t cmd, const char* s, bool error = false) { reply(cmd, (const uint8_t*)s, strlen(s), error); }
void replyJson(uint16_t cmd, const JsonOut& j) { reply(cmd, (const uint8_t*)j.c_str(), j.size()); }

bool linkUp() { return R.link.lastFrameMs && millis() - R.link.lastFrameMs < 1500; }

// Telemetry frame (220 bytes, field order of TELEMETRY_FIELDS)
class Packer {
 public:
  explicit Packer(uint8_t* b) : b_(b) {}
  void u8(uint32_t v) { b_[n_++] = (uint8_t)v; }
  void i8(int32_t v) { u8((uint8_t)(int8_t)constrain(v, -128, 127)); }
  void u16(uint32_t v) { u8(v & 0xFF); u8(v >> 8); }
  void u32(uint32_t v) { u16(v & 0xFFFF); u16(v >> 16); }
  void i32(int32_t v) { u32((uint32_t)v); }
  void f32(float v) { uint32_t x; memcpy(&x, &v, 4); u32(x); }
  size_t n() const { return n_; }
 private:
  uint8_t* b_;
  size_t n_ = 0;
};

// Sensor bits (constants.js SENSORS)
enum : uint16_t { SB_GYRO = 1, SB_ACC = 2, SB_BARO = 4, SB_GPS = 16, SB_RX = 32, SB_OSD = 64, SB_LOG = 128 };

void buildTelemetry(uint8_t* out) {
  const FlightComputer& fc = R.fc;
  const GpsState& g = R.gps;
  const uint32_t now = millis();
  Packer p(out);

  uint8_t flags = 0;
  if (R.armed) flags |= 1;                               // ARMED
  if (R.link.lastFrameMs && !linkUp()) flags |= 2;       // FAILSAFE: link was up, now lost
  if (io::recording()) flags |= 4;                       // RECORDING
  if (logger::active()) flags |= 8;                      // LOGGING
  if (R.sim) flags |= 16;                                // SIM

  uint16_t en = SB_GYRO | SB_ACC | SB_BARO | SB_GPS | SB_RX | SB_OSD | SB_LOG;
  uint16_t present = 0, ok = 0;
  if (R.imuOk) { present |= SB_GYRO | SB_ACC; ok |= SB_GYRO | SB_ACC; }
  if (R.baroOk) { present |= SB_BARO; ok |= SB_BARO; }
  if (g.present) present |= SB_GPS;
  if (g.fix) ok |= SB_GPS;
  if (R.link.lastFrameMs) present |= SB_RX;
  if (linkUp()) ok |= SB_RX;
  if (R.osdLink) { present |= SB_OSD; ok |= SB_OSD; }
  if (R.flashOk) present |= SB_LOG;
  if (R.flashOk && !flashlog::full()) ok |= SB_LOG;

  p.u32(now);
  p.u8(msphost::phase());
  p.u8(flags);
  p.u16(en);
  p.u16(present);
  p.u16(ok);
  for (int i = 0; i < 4; i++) p.f32(fc.ahrs().q[i]);
  for (int i = 0; i < 3; i++) p.f32(fc.lastGyro[i] * 57.29578f);
  // In g using this accelerometer's own 1 g from calibration (scale error removed).
  for (int i = 0; i < 3; i++) p.f32(fc.lastAcc[i] / fc.gCal());
  for (int i = 0; i < 3; i++) p.f32(0);                  // no magnetometer
  p.f32(fc.pressurePa());
  p.f32(fc.baroTempC());
  p.f32(fc.altM());
  p.f32(fc.velMs());
  p.i32(g.latE7);
  p.i32(g.lonE7);
  p.f32(g.altMslCm * 0.01f);
  p.f32(g.speedCms * 0.01f);
  p.f32(g.headingCdeg * 0.01f);
  p.u8(g.fix ? g.fixType : 0);
  p.u8(g.sats);
  p.u16(g.hdopX10 * 10u);
  p.f32(R.power.vbat);
  p.f32(R.power.current);
  p.f32(R.power.mah);
  p.i8(R.link.rssiDbm);
  p.u8(R.link.lq);
  p.i8(R.link.snr);
  p.u8(0);                                               // rf mode (ELRS only)
  for (int i = 0; i < 16; i++) p.u16(R.link.rc[i]);
  // power board channels as rails: RAIL_STATES 0 off, 2 on (web/src/shared/constants.js)
  for (int i = 0; i < 8; i++) p.u8(PDB_ENABLED && i < pdb::N && pdb::get(i + 1) ? 2 : 0);
  p.u8(0);                                               // no pyro channels
  p.u8(0);
  p.u32(io::recElapsedMs());
  p.u32(0);                                              // no recording timeout
  p.u32(flashlog::usedRecords() * logrec::REC_SIZE);
  p.u32(flashlog::capacityRecords() * logrec::REC_SIZE);
  p.f32(fc.maxAltM());
  p.f32(fc.maxVelMs());
  p.f32(fc.maxAccG());
  p.u32(fc.flightTimeMs(now));
  p.u8(R.cpuPct);                                        // share of each second spent working (main.cpp serviceLoadStats)
  // "Loop" in the configurator = the flight-control rate (IMU samples fused per
  // second). The free-running main loop rate is in STATUS / CLI "status".
  p.u16((uint16_t)min<uint32_t>(65535, R.imuHz));
  p.f32(0);                                              // MCU temperature not read
  for (int i = 0; i < 8; i++) p.u16(0);                  // no servo outputs
  p.u8(io::inputMask());
  p.u8(io::outputMask());
  p.u8(io::dvrBits());
}
static_assert(TELEMETRY_SIZE == 220, "keep in sync with web/src/shared/telemetry.js");

// JSON replies
void fcInfo(JsonOut& j) {
  char uid[12];
  snprintf(uid, sizeof uid, "%08lX", (unsigned long)sys::uniqueId());
  j.open('{');
  j.key("name").vstr(settings::get().craftName);
  j.key("fw").vstr(PRS_VERSION);
  j.key("api").vstr(API_VERSION);
  j.key("board").vstr(BOARD_ID);
  j.key("boardLabel").vstr(boardcfg::get().name[0] ? boardcfg::get().name : BOARD_LABEL);
  j.key("generic").vbool(boardcfg::generic());
  j.key("boardConfigured").vbool(boardcfg::configured());
  j.key("target").vstr(boardcfg::get().id);
  j.key("mcu").vstr(BOARD_MCU);
  j.key("uid").vstr(uid);
  j.key("build").vstr(__DATE__ " " __TIME__);
  j.key("sim").vbool(false);
  j.key("firmware").vstr("projectrocketship-3");
  j.key("configWritable").vbool(false);
  // ...except these sections and keys, which CONFIG_SET / CONFIG_SAVE accept.
  settings::writableJson(j);
  j.key("rebootRequired").vbool(settings::needsReboot() || s_boardChanged);
  j.key("imu").vstr(imu::typeName());
  j.close('}');
}

void armingBlockers(JsonOut& j) {
  j.open('[');
  FlightState st = R.fc.state();
  if (!R.imuOk) j.vstr("IMU not detected");
  if (!R.baroOk) j.vstr("Barometer not detected");
  if (st == FlightState::BOOT || st == FlightState::CALIBRATING) j.vstr("Calibrating: keep the rocket vertical and still");
  else if (st != FlightState::PAD) j.vstr("Not on the pad");
  if (!R.flashOk) j.vstr("Log flash not detected");
  else if (flashlog::full()) j.vstr("Log flash full");
  if (R.sim) j.vstr("Simulated flight running");
  j.close(']');
}

void status(JsonOut& j) {
  j.open('{');
  j.key("armingBlockers"); armingBlockers(j);
  j.key("vtx"); vtx::statusJson(j);
  j.key("buzzer").vstr(R.findMe ? "beacon" : "off");
  j.key("gpsRateHz").vint(settings::get().gpsRateHz);
  j.key("osdMessage").vnull();
  j.key("osdProfile").vint(osd_screens::activeProfile());
  j.key("osdOverride").vbool(osd_screens::overridden());
  j.key("osdFont").vnull();
  j.key("ledOverrides").open('[').close(']');
  j.key("ioEdges").open('[');
  for (uint8_t i = 1; i <= 8; i++) j.vint(io::inputEdges(i));
  j.close(']');
  uint8_t d = io::dvrBits();
  j.key("dvrState").open('{');
  j.key("believed").vbool(d & 1);
  j.key("pulsing").vbool(d & 2);
  j.key("pending").vint(-1);
  j.key("mismatch").vbool(d & 4);
  j.close('}');
  if (R.padPosSet) {
    j.key("home").open('{');
    j.key("lat").vnum(R.padLatE7 * 1e-7, 7);
    j.key("lon").vnum(R.padLonE7 * 1e-7, 7);
    j.close('}');
  } else {
    j.key("home").vnull();
  }
  j.key("systemIdle").vbool(false);
  j.key("uptimeMs").vint(millis());
  j.key("unsavedOnFc").vbool(false);
  j.key("pendingTriggers").open('[').close(']');
  j.key("soc").vnull();
  j.key("logActive").vbool(logger::active());
  // Extras specific to this firmware (shown on the Setup tab).
  j.key("flightState").vstr(stateName(R.fc.state()));
  j.key("resetReason").vstr(sys::resetReasonName(R.resetReason));
  j.key("bootCount").vint(R.bootCount);
  j.key("warmRestart").vbool(R.warmRestart);
  j.key("findMe").vbool(R.findMe);
  j.key("gps").vstr(gps::statusText());
  j.key("padDistM").vnum(R.padDistM, 0);
  j.key("padBearingDeg").vnum(R.padBearingDeg, 0);
  j.key("loopAvgUs").vint(R.loopAvgUs);
  j.key("loopHz").vint(R.loopHz);
  j.key("cpuPct").vint(R.cpuPct);
  j.key("loopMaxUs").vint(R.loopMaxUs);
  j.close('}');
}

void downlink(JsonOut& j) {
  uint32_t now = millis();
  j.open('{');
  j.key("link").open('{');
  j.key("mode").vstr(link::modeName());
  j.key("pads").vstr(link::pads());
  j.key("baud").vint(link::baud());
  j.key("radioAgeMs");   // last report from the radio (LoRa RadioStatus or MAVLink RADIO_STATUS)
  if (R.link.lastRadioMs) j.vint(now - R.link.lastRadioMs); else j.vnull();
  j.key("bytesPerSec").vint(link::rate());
  j.key("linkUp").vbool(linkUp());
  j.key("txFrames").vint(R.link.txFrames);
  j.key("txBytes").vint(R.link.txBytes);
  j.key("rxGoodFrames").vint(link::goodFrames());
  j.key("rcAgeMs");
  if (R.link.lastRcMs) j.vint(now - R.link.lastRcMs); else j.vnull();
  j.key("crcErrors").vint(R.link.crcErrors);
  j.key("lastFrameAgeMs");
  if (R.link.lastFrameMs) j.vint(now - R.link.lastFrameMs); else j.vnull();
  // What actually went out, per frame / message type, with the last frame's
  // bytes (the Link > Telemetry tab decodes them).
  j.key("frames").open('{');
  for (int i = 0; i < link::frameKinds(); i++) {
    link::FrameInfo fi;
    if (!link::frameStat(i, fi)) continue;
    char hex[3 * 64 + 1];
    size_t o = 0;
    for (uint8_t k = 0; k < fi.len && o + 4 <= sizeof hex; k++) o += snprintf(hex + o, sizeof hex - o, k ? " %02x" : "%02x", fi.bytes[k]);
    hex[o] = 0;
    j.key(fi.name).open('{').key("count").vint(fi.count).key("rateHz").vnum(fi.rateHz, 2).key("ageMs").vint(fi.ageMs)
        .key("hex").vstr(hex).close('}');
  }
  j.close('}');
  j.close('}');
  j.close('}');
}

// The sections this firmware actually owns. The web UI fills every other
// field from its Foxeer H743 defaults (web/src/shared/defaults.js).
void config(JsonOut& j, const char* only) {
  auto want = [&](const char* s) { return !only[0] || !strcmp(only, s); };
  j.open('{');
  const Settings& cfg = settings::get();
  if (want("board")) {
    j.key("board").open('{');
    j.key("target").vstr(BOARD_ID);
    j.key("name").vstr(cfg.craftName);
    j.key("sensors").open('{');
    const char* imuName = R.imuOk ? imu::typeName() : "MPU6000";   // board default until detected
    j.key("imu").open('{').key("type").vstr(imuName).key("bus").vstr("SPI2").key("rateHz").vint(IMU_RATE_HZ)
        .key("accRange").vint(16).key("gyroRange").vint(2000).close('}');
    j.key("baro").open('{').key("type").vstr("DPS310").key("bus").vstr("I2C1").key("rateHz").vint(64).close('}');
    j.key("flash").open('{').key("type").vstr("W25Q128").key("bus").vstr("SPI3").close('}');
    j.close('}');
    boardcfg::json(j);
    j.close('}');
  }
  if (want("ports")) {
    j.key("ports").open('{').key("uarts").open('[');
    for (int ui = 0; ui < boardcfg::uartCount(); ui++) {
      const BoardUart& u = *boardcfg::uartAt(ui);
      if (u.id == boardcfg::get().gpsUart) continue;
      const char* fn = "none";
      uint32_t baud = 115200;
      if (u.id == cfg.linkUart) { fn = cfg.linkMode == LINK_MODE_MAVLINK ? "mavlink" : "lora"; baud = cfg.linkMode == LINK_MODE_MAVLINK ? MAVLINK_BAUD : LORA_BAUD; }
      else if (u.id == cfg.osdUart) { fn = "displayport"; baud = OSD_BAUD; }
      else if (u.id == cfg.vtxUart) { fn = "vtx_smartaudio"; baud = 4800; }
      j.open('{').key("id").vint(u.id).key("function").vstr(fn).key("baud").vint(baud).key("pads").vstr(u.pads).close('}');
    }
    if (const BoardUart* g = boardcfg::gps())
      j.open('{').key("id").vint(g->id).key("function").vstr("gps").key("baud").vint(cfg.gpsBaud).key("fixed").vbool(true).close('}');
    j.close(']').close('}');
  }
  if (want("receiver")) {
    j.key("receiver").open('{');
    j.key("protocol").vstr(cfg.linkMode == LINK_MODE_MAVLINK ? "mavlink" : "lora");
    j.key("uart").vint(cfg.linkUart);
    const BoardUart* lu = boardUart(cfg.linkUart);
    j.key("pads").vstr(lu ? lu->pads : "");
    j.key("failsafeMs").vint(1500);
    j.key("arm").open('{').key("channel").vint(cfg.armChannel).key("min").vint(1700).key("max").vint(2100).close('}');
    j.key("findMeChannel").vint(cfg.findMeChannel);
    j.close('}');
  }
  if (want("flight")) {
    j.key("flight").open('{');
    j.key("launchAccelG").vnum(cfg.launchAccelG, 2);
    j.key("launchHoldMs").vint(cfg.launchHoldMs);
    j.key("launchAltM").vnum(cfg.launchAltM, 1);
    j.key("burnoutAccelG").vnum(cfg.burnoutAccelG, 2);
    j.key("apogeeLockoutMs").vint(cfg.apogeeLockoutMs);
    j.key("landedVelMs").vnum(cfg.landedVelMs, 1);
    j.key("landedHoldS").vint(cfg.landedHoldS);
    j.key("autoArm").vbool(cfg.autoArm);
    j.key("disarmInFlight").vbool(false);
    j.close('}');
  }
  if (want("power")) {
    j.key("power").open('{');
    j.key("cells").vint(cfg.cells);
    j.key("detectedCells").vint(R.power.cells);
    j.key("vbatScale").vint(cfg.vbatScale10);
    j.key("warnCell").vnum(cfg.cellLowV, 2);
    j.key("currentSensor").vbool(!PDB_ENABLED);
    if (PDB_ENABLED) {
      j.key("pdb").vbool(true);       // the configurator shows the power board's five fixed channels
      pdb::railsJson(j);
    }
    j.close('}');
  }
  if (want("servos")) {
    // No servo outputs in this firmware: the power board owns M1/M2 (CH4/CH5).
    j.key("servos").open('{').key("outputs").open('[');
    for (int i = 1; i <= 4; i++) j.open('{').key("id").vint(i).key("enabled").vbool(false).close('}');
    j.close(']').close('}');
  }
  if (want("gps")) {
    j.key("gps").open('{').key("baud").vint(cfg.gpsBaud).key("rateHz").vint(cfg.gpsRateHz)
        .key("autoConfig").vbool(cfg.gpsUblox).close('}');
  }
  if (want("blackbox")) {
    // What this firmware actually does (config.h), in the configurator's terms
    j.key("blackbox").open('{').key("enabled").vbool(true).key("device").vstr("flash")
        .key("startOn").vstr("launch").key("stopOn").vstr("landed").key("stopDelayS").vint(0)
        .key("rateFlightHz").vint(cfg.logRateFlightHz).key("rateDescentHz").vint(cfg.logRateFlightHz).key("ratePadHz").vint(cfg.logRatePadHz)
        .key("preTriggerMs").vint(cfg.logPreMs).key("preTriggerS").vnum(cfg.logPreMs / 1000.0, 1).key("maxPreTriggerMs").vint(LOG_PRETRIGGER_MS)
        .key("whenFull").vstr("stop").close('}');
  }
  if (want("telemetry")) {
    j.key("telemetry").open('{')
        .key("mavlink").open('{').key("enabled").vbool(cfg.linkMode == LINK_MODE_MAVLINK).key("bytesPerSec").vint(cfg.telemetryBps).close('}')
        .key("lora").open('{').key("enabled").vbool(cfg.linkMode == LINK_MODE_LORA)
        .key("bytesPerSec").vint(link::mode() == LINK_MODE_LORA ? link::rate() : 0).close('}').close('}');
  }
  if (want("osd")) {
    uint8_t sys = osd::analogSystem();
    j.key("osd").open('{').key("enabled").vbool(true).key("mode").vstr(osd::analogMode() ? "analog" : "digital")
        .key("analogSystem").vstr(sys == 2 ? "NTSC" : sys == 1 ? "PAL" : "auto")
        .key("analogChip").vbool(osd::analogPresent()).key("digitalSystem").vstr("dji")
        .key("units").vstr(osd::metric() ? "metric" : "imperial");
    j.key("canvas").open('{').key("cols").vint(cfg.osdCols).key("rows").vint(cfg.osdRows).key("djiHd").vbool(cfg.osdDjiHd).close('}');
    osd_screens::configJson(j);
    j.close('}');
  }
  if (want("vtx")) vtx::configJson(j);
  if (want("leds")) {
    j.key("leds").open('{').key("enabled").vbool(false).close('}');
  }
  j.close('}');
}

// t_ms of a record (every record type keeps it at byte 2).
static uint32_t recordTime(uint32_t index, bool& ok) {
  uint8_t r[64];
  ok = flashlog::readRecord(index, r);
  return ok ? (uint32_t)r[2] | (r[3] << 8) | (r[4] << 16) | ((uint32_t)r[5] << 24) : 0;
}

void logList(JsonOut& j) {
  j.open('{');
  j.key("used").vint(flashlog::usedRecords() * logrec::REC_SIZE);
  j.key("total").vint(flashlog::capacityRecords() * logrec::REC_SIZE);
  j.key("active").vnull();
  j.key("format").vstr("prs3-logrec64");
  j.key("eraseAll").vbool(true);                  // the flash only erases as a whole
  j.key("logs").open('[');
  static const char* const REASON[] = {"Power-up", "Armed", "Recording"};
  for (int i = 0; i < logindex::count(); i++) {
    uint32_t first, records, unixTime;
    uint8_t reason;
    float maxAlt;
    if (!logindex::get(i, first, records, reason, unixTime, maxAlt) || !records) continue;
    char name[24];
    snprintf(name, sizeof name, "LOG%03d", i + 1);
    j.open('{');
    j.key("id").vint(i + 1);
    j.key("name").vstr(name);
    j.key("reason").vstr(reason < 3 ? REASON[reason] : "Log");
    j.key("created");
    if (unixTime) j.vint((long)unixTime).raw("000"); else j.vnull();   // ms since 1970
    j.key("size").vint(records * logrec::REC_SIZE);
    bool ok1, ok2;
    uint32_t t0 = recordTime(first, ok1), t1 = recordTime(first + records - 1, ok2);
    j.key("durationS");
    if (ok1 && ok2 && t1 >= t0) j.vnum((t1 - t0) / 1000.0, 1); else j.vnull();
    bool last = i == logindex::count() - 1;
    j.key("maxAlt");
    if (maxAlt > 0) j.vnum(maxAlt, 1); else if (last && R.fc.maxAltM() > 0) j.vnum(R.fc.maxAltM(), 1); else j.vnull();
    j.key("format").vstr("prs3-logrec64");
    j.close('}');
  }
  j.close(']');
  j.close('}');
}

// COMMAND
void command(const char* js) {
  char cmd[24] = "", st[16] = "", msg[96] = "";
  jsonStr(js, "cmd", cmd, sizeof cmd);
  bool ok = true;
  CommandMsg c{0, 0, 0, 0};
  bool flightCmd = true;
  if (!strcmp(cmd, "arm")) { c.cmd = CMD_ARM; c.arg = 1; }
  else if (!strcmp(cmd, "disarm")) { c.cmd = CMD_ARM; c.arg = 0; }
  else if (!strcmp(cmd, "zero_baro")) c.cmd = CMD_ZERO_BARO;
  else if (!strcmp(cmd, "log")) { jsonStr(js, "state", st, sizeof st); c.cmd = strcmp(st, "stop") ? CMD_LOG_START : CMD_LOG_STOP; }
  else if (!strcmp(cmd, "buzzer")) { jsonStr(js, "pattern", st, sizeof st); c.cmd = CMD_FINDME; c.arg = strcmp(st, "off") ? 1 : 0; }
  else if (!strcmp(cmd, "findme")) { jsonStr(js, "state", st, sizeof st); c.cmd = CMD_FINDME; c.arg = strcmp(st, "off") ? 1 : 0; }
  else if (!strcmp(cmd, "sim_flight")) { c.cmd = CMD_SIM_START; c.key = DANGER_KEY; }
  else if (!strcmp(cmd, "ping")) c.cmd = CMD_PING;
  else if (!strcmp(cmd, "vtx")) {
    flightCmd = false;
    long lvl;
    if (!vtx::active()) { ok = false; snprintf(msg, sizeof msg, "no SmartAudio UART set (Ports)"); }
    else if (jsonStr(js, "mode", st, sizeof st)) { vtx::setPit(!strcmp(st, "pit")); snprintf(msg, sizeof msg, "VTX %s", st); }
    else if (jsonNum(js, "level", lvl)) { vtx::setPowerIndex((uint8_t)lvl); snprintf(msg, sizeof msg, "VTX power %ld", lvl); }
  }
  else if (!strcmp(cmd, "osd_profile")) {
    // "Show on FC": preview a profile on the goggles until the next arm (null = automatic)
    flightCmd = false;
    long prof = -1;
    if (!jsonNum(js, "profile", prof)) prof = -1;
    osd_screens::setOverride((int)prof);
    if (prof >= 0) snprintf(msg, sizeof msg, "OSD shows profile %ld until the next arm", prof + 1);
    else snprintf(msg, sizeof msg, "OSD profile back to automatic");
  }
  else if (!strcmp(cmd, "rail") || !strcmp(cmd, "output")) {
    long ch = 0;
    jsonNum(js, "rail", ch) || jsonNum(js, "id", ch);
    jsonStr(js, "state", st, sizeof st);
    bool on = !strcmp(st, "on") || (!strcmp(st, "toggle") && !pdb::get(ch));
    c.cmd = CMD_OUTPUT;
    c.arg = (ch & 0xFF) | (on ? 0x100 : 0);
  }
  else if (!strcmp(cmd, "calibrate_acc")) {
    flightCmd = false;
    if (R.fc.state() == FlightState::PAD || R.fc.state() == FlightState::CALIBRATING) {
      R.fc.restartCalibration(millis());
      snprintf(msg, sizeof msg, "Recalibrating: keep the rocket vertical and still");
    } else { ok = false; snprintf(msg, sizeof msg, "Only on the pad"); }
  }
  else if (io::command(cmd, js, ok, msg, sizeof msg)) flightCmd = false;
  else {
    JsonOut j(s_json, sizeof s_json);
    j.open('{').key("ok").vbool(false);
    snprintf(msg, sizeof msg, "'%s' is not supported by the " BOARD_LABEL " firmware", cmd);
    j.key("msg").vstr(msg).close('}');
    return replyJson(COMMAND, j);
  }
  if (flightCmd) {
    ok = runCommand(c, "USB");
    snprintf(msg, sizeof msg, ok ? "%s OK" : "%s refused (see events)", cmd);
  }
  JsonOut j(s_json, sizeof s_json);
  j.open('{').key("ok").vbool(ok).key("msg").vstr(msg).close('}');
  replyJson(COMMAND, j);
}

void handle(uint16_t cmd, const uint8_t* p, uint16_t n) {
  s_rx[n] = 0;                                // payloads used as text are NUL-terminated
  JsonOut j(s_json, sizeof s_json);
  switch (cmd) {
    case FC_INFO: fcInfo(j); return replyJson(cmd, j);
    case TELEMETRY: {
      uint8_t t[TELEMETRY_SIZE];
      buildTelemetry(t);
      return reply(cmd, t, sizeof t);
    }
    case STREAM_SET:
      s_streamHz = n >= 2 ? (uint16_t)(p[0] | (p[1] << 8)) : 0;
      if (s_streamHz > 50) s_streamHz = 50;
      return reply(cmd, nullptr, 0);
    case GPS_SV: return replyText(cmd, "[]");
    case STATUS: status(j); return replyJson(cmd, j);
    case DOWNLINK: downlink(j); return replyJson(cmd, j);
    case CONFIG_GET: config(j, (const char*)s_rx); return replyJson(cmd, j);
    case CONFIG_SET: {
      char section[16] = "";
      jsonStr((const char*)s_rx, "section", section, sizeof section);
      const char* data = jsonFind((const char*)s_rx, "data");
      if (!data) return replyText(cmd, "missing data", true);
      if (R.fc.inFlight()) return replyText(cmd, "refused: in flight", true);
      char err[80] = "";
      bool ok = true;
      if (!strcmp(section, "osd")) {
        osd::applyJson(data);
        ok = !jsonFind(data, "canvas") || settings::applyJson("osd", data, err, sizeof err);
      } else if (!strcmp(section, "board") && jsonFind(data, "pins")) {
        ok = boardcfg::applyJson(jsonFind(data, "pins"), err, sizeof err) && boardcfg::save();
        if (ok) s_boardChanged = true;
        if (ok && jsonFind(data, "name")) ok = settings::applyJson(section, data, err, sizeof err);
      } else if (!strcmp(section, "vtx")) {
        ok = vtx::applyJson(data, err, sizeof err);
      } else if (!strcmp(section, "power")) {
        if (PDB_ENABLED && jsonFind(data, "rails") && !pdb::applyRailsJson(data, err, sizeof err)) ok = false;
        else ok = settings::applyJson("power", data, err, sizeof err);
      } else {
        ok = settings::applyJson(section, data, err, sizeof err);
      }
      if (!ok) return replyText(cmd, err[0] ? err : "bad value", true);
      j.open('{').key("ok").vbool(true).key("reboot").vbool(settings::needsReboot() || s_boardChanged).close('}');
      return replyJson(cmd, j);
    }
    case CONFIG_SAVE:
      if (R.fc.inFlight()) return replyText(cmd, "refused: in flight", true);
      if ((PDB_ENABLED && !pdb::save()) || !osd::save() || !settings::save() || !vtx::save()) return replyText(cmd, "saving to the FC's flash failed", true);
      j.open('{').key("ok").vbool(true).key("reboot").vbool(settings::needsReboot() || s_boardChanged).close('}');
      return replyJson(cmd, j);
    case CONFIG_DEFAULTS:
      if (R.fc.inFlight()) return replyText(cmd, "refused: in flight", true);
      settings::restoreDefaults();
      if (!settings::save()) return replyText(cmd, "saving to the FC's flash failed", true);
      j.open('{').key("ok").vbool(true).key("reboot").vbool(settings::needsReboot() || s_boardChanged).close('}');
      return replyJson(cmd, j);
    case COMMAND: return command((const char*)s_rx);
    case LOG_LIST: logList(j); return replyJson(cmd, j);
    case LOG_READ: {
      if (n < 8) return replyText(cmd, "bad request", true);
      uint32_t off = p[2] | (p[3] << 8) | (p[4] << 16) | ((uint32_t)p[5] << 24);
      uint16_t len = p[6] | (p[7] << 8);
      if (flashlog::erasing()) return replyText(cmd, "log flash is erasing", true);
      if (off % logrec::REC_SIZE) return replyText(cmd, "offset must be a multiple of 64", true);
      if (len > 4096) len = 4096;
      static uint8_t buf[4096];
      // Offsets are within the log asked for (LOG_LIST ids, 1 = oldest).
      uint16_t id = p[0] | (p[1] << 8);
      uint32_t base = 0, records = flashlog::usedRecords(), ut;
      uint8_t rr;
      float ma;
      if (!logindex::get(id - 1, base, records, rr, ut, ma) && logindex::count()) return replyText(cmd, "no such log", true);
      uint32_t first = off / logrec::REC_SIZE, got = 0;
      if (first >= records) return reply(cmd, buf, 0);
      if (len / logrec::REC_SIZE > records - first) len = (records - first) * logrec::REC_SIZE;
      first += base;
      for (uint32_t i = 0; i < len / logrec::REC_SIZE; i++) {
        if (!flashlog::readRecord(first + i, buf + got)) break;
        got += logrec::REC_SIZE;
      }
      return reply(cmd, buf, got);
    }
    case LOG_ERASE: {
      CommandMsg c{CMD_ERASE_LOG, DANGER_KEY, 0, 0};
      bool ok = runCommand(c, "USB");
      j.open('{').key("ok").vbool(ok);
      if (!ok) j.key("msg").vstr("Erase refused: only on the pad or after landing");
      j.close('}');
      return replyJson(cmd, j);
    }
    case CLI: {
      BufPrint out(s_json, sizeof s_json);
      console::execLine((const char*)s_rx, out);
      return reply(cmd, (const uint8_t*)s_json, out.n());
    }
    case REBOOT: {
      if (R.fc.inFlight()) return replyText(cmd, "refused: in flight", true);
      reply(cmd, nullptr, 0);
      Serial.flush();
      flashlog::waitIdle(2000);
      delay(100);
      if (n && p[0] == 1) sys::rebootToDfu();
      sys::reboot();
      return;
    }
    case RADIO_PT: {
      // Bytes to the rocket LoRa radio; reply = what it sent back.
      if (link::mode() != LINK_MODE_LORA) return replyText(cmd, "the radio link is not set to the LoRa radio (Ports / Receiver)", true);
      if (R.fc.inFlight()) return replyText(cmd, "refused: in flight", true);
      static uint8_t buf[1024];
      size_t k = link::passthrough(p, n, buf, sizeof buf);
      return reply(cmd, buf, k);
    }
    case RADIO_BRIDGE:
      // USB becomes a plain serial link to the rocket radio (link.h).
      if (link::mode() != LINK_MODE_LORA) return replyText(cmd, "the radio link is not set to the LoRa radio (Ports / Receiver)", true);
      if (R.fc.inFlight()) return replyText(cmd, "refused: in flight", true);
      reply(cmd, nullptr, 0);
      Serial.flush();
      link::bridgeBegin();
      return;
    case OSD_FONT_WRITE:
      // One character into the analog OSD chip's font memory: u8 code + 54 bytes.
      if (n != 55) return replyText(cmd, "expected 55 bytes (code + 54)", true);
      if (R.armed || R.fc.inFlight()) return replyText(cmd, "refused: disarm first", true);
      if (!osd::analogPresent()) return replyText(cmd, "no analog OSD chip detected", true);
      if (!osd::writeFontChar(p[0], p + 1)) return replyText(cmd, "font write did not complete", true);
      return reply(cmd, nullptr, 0);
    default: return replyText(cmd, "unsupported command", true);
  }
}

}  // namespace

namespace msphost {

uint8_t phase() {
  switch (R.fc.state()) {
    case FlightState::PAD: return PH_W_PAD;
    case FlightState::BOOST: return PH_W_BOOST;
    case FlightState::COAST: return PH_W_COAST;
    // No pyro / parachute stages in this firmware: the whole descent shows as
    // "Drogue descent", the configurator's first descent phase.
    case FlightState::DESCENT: return PH_W_DROGUE;
    case FlightState::LANDED: return PH_W_LANDED;
    default: return PH_W_SAFE;            // BOOT, CALIBRATING
  }
}

bool active() { return s_lastRxMs && millis() - s_lastRxMs < ACTIVE_MS; }

bool feed(uint8_t b, bool lineEmpty) {
  switch (s_st) {
    case S_IDLE:
      if (b == '$' && lineEmpty) { s_st = S_X; return true; }
      return false;
    case S_X: s_st = b == 'X' ? S_DIR : S_IDLE; return true;
    case S_DIR: s_st = b == '<' ? S_FLAG : S_IDLE; return true;
    case S_FLAG: s_crc = crc8(0, b); s_st = S_CMD0; return true;
    case S_CMD0: s_cmd = b; s_crc = crc8(s_crc, b); s_st = S_CMD1; return true;
    case S_CMD1: s_cmd |= b << 8; s_crc = crc8(s_crc, b); s_st = S_LEN0; return true;
    case S_LEN0: s_len = b; s_crc = crc8(s_crc, b); s_st = S_LEN1; return true;
    case S_LEN1:
      s_len |= b << 8;
      s_crc = crc8(s_crc, b);
      s_pos = 0;
      s_st = s_len ? S_DATA : S_CRC;
      return true;
    case S_DATA:
      if (s_pos < RX_MAX) s_rx[s_pos] = b;
      s_pos++;
      s_crc = crc8(s_crc, b);
      if (s_pos == s_len) s_st = S_CRC;
      return true;
    case S_CRC:
      s_st = S_IDLE;
      if (b != s_crc) return true;          // drop; the configurator retries
      s_lastRxMs = millis();
      if (s_len > RX_MAX) { replyText(s_cmd, "request too large", true); return true; }
      handle(s_cmd, s_rx, s_len);
      return true;
  }
  return false;
}

void poll() {
  if (!s_streamHz) return;
  uint32_t now = millis();
  if (!active()) { s_streamHz = 0; return; }   // configurator went away
  if (now - s_lastStreamMs < 1000u / s_streamHz) return;
  s_lastStreamMs = now;
  // Skip a frame only if the host isn't draining the USB queue. Don't ask for
  // room for the whole frame: the queue can be smaller than one (write()
  // then streams it out in pieces as the host reads).
  if (Serial.availableForWrite() < 64) return;
  uint8_t t[TELEMETRY_SIZE];
  buildTelemetry(t);
  reply(TELEMETRY, t, sizeof t);
}

void pushEvent(uint8_t code, uint8_t severity, const char* text) {
  if (!active()) return;
  static const char* const CODES[] = {"", "boot", "calibrated", "launch", "burnout", "apogee", "landed",
                                      "false_launch", "sensor_fail", "sensor_recover", "log_full", "warm_restart",
                                      "cmd_ack", "cmd_reject", "gps_fix", "gps_lost", "low_batt", "arm", "disarm", "info"};
  const char* c = code < sizeof(CODES) / sizeof(CODES[0]) ? CODES[code] : "info";
  bool flight = code >= EV_CALIBRATED && code <= EV_FALSE_LAUNCH;
  const char* level = flight ? "event" : severity == SEV_CRIT ? "error" : severity == SEV_WARN ? "warn" : "info";
  char buf[160];
  JsonOut j(buf, sizeof buf);
  j.open('{').key("t").vint(millis()).key("level").vstr(level).key("code").vstr(c).key("msg").vstr(text).close('}');
  reply(EVENT, (const uint8_t*)j.c_str(), j.size());
}

}  // namespace msphost
