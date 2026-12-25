#include "settings.h"
#include "prs_board.h"
#include "config.h"
#include "json_util.h"
#include "settings_store.h"
#include "boardcfg.h"
#include "flight.h"
#include <stdio.h>
#include <stddef.h>
#include <string.h>
#include <ctype.h>

namespace {
constexpr uint32_t KIND = 0x31544553;   // "SET1"
constexpr uint16_t LAYOUT = 1;
Settings s_cur, s_boot;
uint32_t s_gen = 0;

Settings defaults() {
  Settings s{};
  s.version = LAYOUT;
  strncpy(s.craftName, CRAFT_NAME, sizeof s.craftName - 1);
  s.linkMode = LINK_MODE;
  // Defaults from config.h, adjusted to the UARTs this board has.
  auto firstFree = [](uint8_t not1) -> uint8_t {
    for (int i = 0; i < boardcfg::uartCount(); i++) {
      uint8_t id = boardcfg::uartAt(i)->id;
      if (id != boardcfg::get().gpsUart && id != not1) return id;
    }
    return 0;
  };
  s.linkUart = boardUart(LINK_UART) ? LINK_UART : firstFree(0);
  s.osdUart = boardUart(OSD_UART) && OSD_UART != s.linkUart ? OSD_UART : 0;
  s.vtxUart = boardUart(VTX_UART) ? VTX_UART : 0;
  s.telemetryBps = TELEMETRY_BYTES_PER_SEC;
  s.armChannel = RC_ARM_CHANNEL;
  s.findMeChannel = RC_FINDME_CHANNEL;
  s.autoArm = AUTO_ARM;
  FlightConfig fc;
  s.launchAccelG = LAUNCH_ACCEL_G;
  s.launchHoldMs = fc.launchAccelMs;
  s.launchAltM = fc.launchAltM;
  s.burnoutAccelG = fc.burnoutAccelG;
  s.apogeeLockoutMs = APOGEE_LOCKOUT_MS;
  s.landedVelMs = fc.landedVelMs;
  s.landedHoldS = fc.landedMs / 1000;
  s.cells = BATTERY_CELLS;
  s.cellLowV = CELL_LOW_V;
  s.vbatScale10 = boardcfg::get().vbatScale;           // the board's divider (Betaflight vbat_scale)
  s.gpsBaud = GPS_BAUD;
  s.gpsRateHz = GPS_RATE_HZ;
  s.gpsUblox = GPS_CONFIGURE_UBLOX;
  s.logRateFlightHz = LOG_RATE_FLIGHT_HZ;
  s.logRatePadHz = LOG_RATE_PAD_HZ;
  s.logPreMs = LOG_PRETRIGGER_MS;
  s.osdCols = OSD_COLS;
  s.osdRows = OSD_ROWS;
  s.osdDjiHd = OSD_DJI_HD;
  return s;
}

bool uartOk(uint8_t id) { return id == 0 || boardUart(id) || !boardcfg::uartCount(); }   // no UARTs yet: not set up

// Range checks shared by every section. Returns an error message or nullptr.
const char* validate(const Settings& s) {
  if (!s.craftName[0]) return "craft name is empty";
  for (const char* p = s.craftName; *p; p++) if (*p < 32 || *p > 126) return "craft name: use plain letters and digits";
  if (s.linkMode != LINK_MODE_LORA && s.linkMode != LINK_MODE_MAVLINK) return "unknown link mode";
  if (!uartOk(s.linkUart)) return "link UART not available on this board";
  if (!uartOk(s.osdUart) || !uartOk(s.vtxUart)) return "UART not available on this board";
  if (s.osdUart && s.osdUart == s.linkUart) return "the air unit and the radio link need different UARTs";
  if (s.vtxUart && (s.vtxUart == s.linkUart || s.vtxUart == s.osdUart)) return "SmartAudio needs its own UART";
  if (s.telemetryBps < 50 || s.telemetryBps > 20000) return "telemetry rate must be 50-20000 B/s";
  auto ch = [](uint8_t c) { return c == 0 || (c >= 5 && c <= 16); };
  if (!ch(s.armChannel) || !ch(s.findMeChannel)) return "switch channels are AUX 5-16 (0 = none)";
  if (s.armChannel && s.armChannel == s.findMeChannel) return "arm and find-me need different channels";
  if (s.launchAccelG < 1.2f || s.launchAccelG > 20) return "launch acceleration must be 1.2-20 g";
  if (s.launchHoldMs < 10 || s.launchHoldMs > 1000) return "launch hold must be 10-1000 ms";
  if (s.launchAltM < 5 || s.launchAltM > 300) return "launch altitude must be 5-300 m";
  if (s.burnoutAccelG < -2 || s.burnoutAccelG > 5) return "burnout acceleration must be -2 to 5 g";
  if (s.apogeeLockoutMs > 60000) return "apogee lockout must be at most 60 s";
  if (s.landedVelMs < 0.5f || s.landedVelMs > 10) return "landed speed must be 0.5-10 m/s";
  if (s.landedHoldS < 1 || s.landedHoldS > 60) return "landed hold must be 1-60 s";
  if (s.cells > 12) return "cells must be 0 (auto) to 12";
  if (s.cellLowV < 2.8f || s.cellLowV > 4.2f) return "low cell voltage must be 2.8-4.2 V";
  if (s.vbatScale10 < 50 || s.vbatScale10 > 400) return "voltage scale must be 50-400";
  const uint32_t bauds[] = {9600, 19200, 38400, 57600, 115200, 230400};
  bool baudOk = false;
  for (uint32_t b : bauds) baudOk |= s.gpsBaud == b;
  if (!baudOk) return "GPS baud must be 9600-230400";
  if (s.gpsRateHz < 1 || s.gpsRateHz > 25) return "GPS rate must be 1-25 Hz";
  if (s.logRateFlightHz < 10 || s.logRateFlightHz > IMU_RATE_HZ) return "flight log rate must be 10 Hz up to the IMU rate";
  if (s.logRatePadHz < 1 || s.logRatePadHz > 100) return "pad log rate must be 1-100 Hz";
  if (s.logPreMs > LOG_PRETRIGGER_MS) return "pre-launch buffer is too long for this build";
  if (s.osdCols < 30 || s.osdCols > 60 || s.osdRows < 13 || s.osdRows > 22) return "OSD canvas must be 30-60 x 13-22";
  return nullptr;
}

// Small readers: leave the value alone when the key is missing.
void num8(const char* js, const char* k, uint8_t& v) { long x; if (jsonNum(js, k, x)) v = (uint8_t)constrain(x, 0, 255); }
void num16(const char* js, const char* k, uint16_t& v) { long x; if (jsonNum(js, k, x)) v = (uint16_t)constrain(x, 0, 65535); }
void num32(const char* js, const char* k, uint32_t& v) { long x; if (jsonNum(js, k, x) && x >= 0) v = (uint32_t)x; }
void flt(const char* js, const char* k, float& v) { float x; if (jsonFloat(js, k, x)) v = x; }
void flag(const char* js, const char* k, uint8_t& v) { bool b; if (jsonBool(js, k, b)) v = b; }

uint8_t linkModeFrom(const char* proto, uint8_t fallback) {
  if (!strcmp(proto, "lora")) return LINK_MODE_LORA;
  if (!strcmp(proto, "mavlink")) return LINK_MODE_MAVLINK;
  return fallback;
}

// ports.uarts: [{"id":7,"function":"lora",...}, ...]
// Returns an error if two UARTs claim the radio link (it would silently use one).
const char* applyPorts(const char* data, Settings& s) {
  const char* arr = jsonFind(data, "uarts");
  if (!arr) return nullptr;
  uint8_t link = 0, osd = 0, vtx = 0, mode = s.linkMode, links = 0;
  for (const char* p = strchr(arr, '{'); p; p = strchr(p + 1, '{')) {
    long id;
    char fn[20] = "";
    if (!jsonNum(p, "id", id) || !jsonStr(p, "function", fn, sizeof fn)) continue;
    const char* end = strchr(p, '}');
    if (end && jsonFind(p, "function") > end) continue;      // "function" belongs to a later entry
    if (!strcmp(fn, "lora") || !strcmp(fn, "mavlink") || !strcmp(fn, "serialrx")) { link = id; mode = linkModeFrom(fn, mode); links++; }
    else if (!strcmp(fn, "displayport")) osd = id;
    else if (!strcmp(fn, "vtx_smartaudio")) vtx = id;
  }
  if (links > 1) return "only one UART can be the radio link: set the other to Disabled";
  if (link) { s.linkUart = link; s.linkMode = mode; }
  s.osdUart = osd;
  s.vtxUart = vtx;
  return nullptr;
}
enum PType : uint8_t { U8, U16, F32 };
struct Param { const char* name; PType type; size_t off; };
#define P(n, t, f) {n, t, offsetof(Settings, f)}
const Param PARAMS[] = {
  P("LAUNCH_ACC_G", F32, launchAccelG), P("LAUNCH_HOLD_MS", U16, launchHoldMs), P("LAUNCH_ALT_M", F32, launchAltM),
  P("BURNOUT_ACC_G", F32, burnoutAccelG), P("APOGEE_LOCK_MS", U16, apogeeLockoutMs), P("LANDED_VEL", F32, landedVelMs),
  P("LANDED_HOLD_S", U8, landedHoldS), P("ARM_CHAN", U8, armChannel), P("FINDME_CHAN", U8, findMeChannel),
  P("AUTO_ARM", U8, autoArm), P("BATT_CELLS", U8, cells), P("BATT_LOW_V", F32, cellLowV),
  P("VBAT_SCALE", U16, vbatScale10), P("GPS_RATE_HZ", U8, gpsRateHz), P("LOG_FLIGHT_HZ", U16, logRateFlightHz),
  P("LOG_PAD_HZ", U16, logRatePadHz), P("LOG_PRE_MS", U16, logPreMs), P("TLM_BPS", U16, telemetryBps),
};
#undef P
constexpr int NPARAMS = sizeof(PARAMS) / sizeof(PARAMS[0]);

float readField(const Settings& s, const Param& p) {
  const uint8_t* b = (const uint8_t*)&s + p.off;
  switch (p.type) {
    case U8: return *b;
    case U16: { uint16_t v; memcpy(&v, b, 2); return v; }
    default: { float v; memcpy(&v, b, 4); return v; }
  }
}

void writeField(Settings& s, const Param& p, float v) {
  uint8_t* b = (uint8_t*)&s + p.off;
  switch (p.type) {
    case U8: *b = (uint8_t)constrain(lroundf(v), 0, 255); break;
    case U16: { uint16_t x = (uint16_t)constrain(lroundf(v), 0, 65535); memcpy(b, &x, 2); break; }
    default: memcpy(b, &v, 4); break;
  }
}
}  // namespace

namespace settings {

int paramCount() { return NPARAMS; }
const char* paramName(int i) { return i >= 0 && i < NPARAMS ? PARAMS[i].name : ""; }
float paramGet(int i) { return i >= 0 && i < NPARAMS ? readField(s_cur, PARAMS[i]) : 0; }

int paramIndex(const char* name) {
  for (int i = 0; i < NPARAMS; i++) if (!strncmp(PARAMS[i].name, name, 16)) return i;
  return -1;
}

bool paramSet(int i, float v, char* err, size_t errLen) {
  if (i < 0 || i >= NPARAMS || !isfinite(v)) { snprintf(err, errLen, "bad parameter"); return false; }
  Settings s = s_cur;
  writeField(s, PARAMS[i], v);
  if (const char* e = validate(s)) { snprintf(err, errLen, "%s", e); return false; }
  s_cur = s;
  s_gen++;
  return save();
}

void begin() {
  s_cur = defaults();
  Settings saved{};
  if (store::load(KIND, &saved, sizeof saved) == sizeof saved && saved.version == LAYOUT && !validate(saved)) s_cur = saved;
  s_boot = s_cur;
}

const Settings& get() { return s_cur; }
const Settings& boot() { return s_boot; }

bool needsReboot() {
  const Settings &a = s_cur, &b = s_boot;
  return a.linkMode != b.linkMode || a.linkUart != b.linkUart || a.osdUart != b.osdUart || a.vtxUart != b.vtxUart ||
         a.gpsBaud != b.gpsBaud || a.osdCols != b.osdCols || a.osdRows != b.osdRows || a.osdDjiHd != b.osdDjiHd;
}

bool applyJson(const char* section, const char* data, char* err, size_t errLen) {
  Settings s = s_cur;
  if (!strcmp(section, "board")) {
    char name[sizeof s.craftName];
    if (jsonStr(data, "name", name, sizeof name)) {
      for (char* p = name; *p; p++) *p = toupper(*p);
      strcpy(s.craftName, name);
    }
  } else if (!strcmp(section, "ports")) {
    if (const char* e = applyPorts(data, s)) { snprintf(err, errLen, "%s", e); return false; }
  } else if (!strcmp(section, "receiver")) {
    char proto[16];
    if (jsonStr(data, "protocol", proto, sizeof proto)) s.linkMode = linkModeFrom(proto, s.linkMode);
    num8(data, "uart", s.linkUart);
    if (const char* arm = jsonFind(data, "arm")) num8(arm, "channel", s.armChannel);
    num8(data, "findMeChannel", s.findMeChannel);
  } else if (!strcmp(section, "flight")) {
    flt(data, "launchAccelG", s.launchAccelG);
    num16(data, "launchHoldMs", s.launchHoldMs);
    flt(data, "launchAltM", s.launchAltM);
    flt(data, "burnoutAccelG", s.burnoutAccelG);
    num16(data, "apogeeLockoutMs", s.apogeeLockoutMs);
    flt(data, "landedVelMs", s.landedVelMs);
    num8(data, "landedHoldS", s.landedHoldS);
    flag(data, "autoArm", s.autoArm);
  } else if (!strcmp(section, "power")) {
    num8(data, "cells", s.cells);
    flt(data, "warnCell", s.cellLowV);
    num16(data, "vbatScale", s.vbatScale10);
  } else if (!strcmp(section, "gps")) {
    num32(data, "baud", s.gpsBaud);
    num8(data, "rateHz", s.gpsRateHz);
    flag(data, "autoConfig", s.gpsUblox);
  } else if (!strcmp(section, "blackbox")) {
    num16(data, "rateFlightHz", s.logRateFlightHz);
    num16(data, "ratePadHz", s.logRatePadHz);
    long ms;
    float sec;
    if (jsonNum(data, "preTriggerMs", ms)) s.logPreMs = (uint16_t)constrain(ms, 0, 65535);
    else if (jsonFloat(data, "preTriggerS", sec)) s.logPreMs = (uint16_t)constrain(lroundf(sec * 1000), 0, 65535);
  } else if (!strcmp(section, "telemetry")) {
    if (const char* m = jsonFind(data, "mavlink")) num16(m, "bytesPerSec", s.telemetryBps);
  } else if (!strcmp(section, "osd")) {
    if (const char* c = jsonFind(data, "canvas")) {
      num8(c, "cols", s.osdCols);
      num8(c, "rows", s.osdRows);
      flag(c, "djiHd", s.osdDjiHd);
    }
  } else {
    snprintf(err, errLen, "%s is not adjustable in this firmware", section);
    return false;
  }
  if (const char* e = validate(s)) {
    snprintf(err, errLen, "%s", e);
    return false;
  }
  s_cur = s;
  s_gen++;
  return true;
}

uint32_t generation() { return s_gen; }

void flightConfig(FlightConfig& fc) {
  fc.launchAccelG = s_cur.launchAccelG;
  fc.launchAccelMs = s_cur.launchHoldMs;
  fc.launchAltM = s_cur.launchAltM;
  fc.burnoutAccelG = s_cur.burnoutAccelG;
  fc.apogeeLockoutMs = s_cur.apogeeLockoutMs;
  fc.landedVelMs = s_cur.landedVelMs;
  fc.landedMs = s_cur.landedHoldS * 1000u;
}

bool save() { return store::save(KIND, &s_cur, sizeof s_cur); }

void restoreDefaults() { s_cur = defaults(); s_gen++; }

void writableJson(JsonOut& j) {
  j.key("writableSections").open('[');
  const char* secs[] = {"board", "ports", "receiver", "flight", "power", "gps", "blackbox", "telemetry", "osd", "vtx"};
  for (const char* s : secs) j.vstr(s);
  j.close(']');
  j.key("writableKeys").open('{');
  if (boardcfg::generic()) j.key("board").open('[').vstr("name").vstr("pins").close(']');
  else j.key("board").open('[').vstr("name").close(']');
  j.key("ports").open('[').vstr("uarts").close(']');
  j.key("receiver").open('[').vstr("protocol").vstr("arm").vstr("findMeChannel").close(']');
  j.key("flight").open('[').vstr("launchAccelG").vstr("launchHoldMs").vstr("launchAltM").vstr("burnoutAccelG")
      .vstr("apogeeLockoutMs").vstr("landedVelMs").vstr("landedHoldS").vstr("autoArm").close(']');
  j.key("power").open('[').vstr("cells").vstr("warnCell").vstr("vbatScale").vstr("rails").close(']');
  j.key("gps").open('[').vstr("baud").vstr("rateHz").vstr("autoConfig").close(']');
  j.key("blackbox").open('[').vstr("rateFlightHz").vstr("ratePadHz").vstr("preTriggerS").close(']');
  j.key("telemetry").open('[').vstr("mavlink").close(']');
  j.key("osd").open('[').vstr("mode").vstr("analogSystem").vstr("units").vstr("profiles").vstr("switching").vstr("canvas").close(']');
  j.key("vtx").open('[').vstr("enabled").vstr("band").vstr("channel").vstr("power").vstr("table").close(']');
  j.close('}');
}

}  // namespace settings
