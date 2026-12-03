#include "osd_screens.h"
#include "osd_layout.h"
#include "osd.h"
#include "settings.h"
#include "json_util.h"
#include "settings_store.h"
#include "state.h"
#include "io_core.h"
#include "pdb.h"
#include "flashlog.h"
#include "msp_host.h"
#include "rocket_proto.h"
#include "config.h"
#include <math.h>

using namespace proto;

namespace {
// Element catalogue: the configurator's ids (web/src/shared/osd.js)
enum Code : uint8_t {
  E_CRAFT, E_ARMED, E_PHASE, E_ALT, E_VS, E_MAXALT, E_MAXVEL, E_ACC, E_TILT, E_TIMER, E_CROSS, E_VBAT, E_CELL,
  E_CURRENT, E_MAH, E_SYS, E_RAILS, E_PYRO, E_REC, E_RECTO, E_LOG, E_RSSI, E_LQ, E_SNR, E_SATS, E_LAT, E_LON,
  E_HOME, E_GSPEED, E_BTEMP, E_MCUTEMP, E_CLOCK, E_WARN, E_DEBUG, E_DVR, E_MSG, E_RAIL1, E_RAIL5 = E_RAIL1 + 4,
  // new codes go at the end only: saved layouts store these numbers
  E_PADDIR, E_APOGEE, E_COUNT
};
struct ElDef { const char* id; uint8_t width; };
const ElDef EL[E_COUNT] = {
  {"craft_name", 16}, {"armed", 6}, {"phase", 8}, {"alt", 11}, {"vspeed", 9}, {"max_alt", 10}, {"max_vel", 12},
  {"acc", 9}, {"tilt", 9}, {"flight_timer", 8}, {"crosshair", 3}, {"vbat", 6}, {"cell", 8}, {"current", 6},
  {"mah", 7}, {"system_state", 10}, {"rails", 30}, {"pyro", 12}, {"rec", 10}, {"rec_timeout", 13}, {"log", 12},
  {"rssi", 7}, {"lq", 6}, {"snr", 7}, {"gps_sats", 9}, {"gps_lat", 11}, {"gps_lon", 12}, {"home_dist", 10},
  {"gspeed", 10}, {"baro_temp", 5}, {"mcu_temp", 8}, {"clock", 8}, {"warnings", 13}, {"debug_input", 12},
  {"dvr_state", 8}, {"message", 16}, {"rail_1", 10}, {"rail_2", 10}, {"rail_3", 10}, {"rail_4", 10}, {"rail_5", 10},
  {"pad_dir", 14}, {"apogee", 20},
};

int codeOf(const char* id) {
  for (int i = 0; i < E_COUNT; i++) if (!strcmp(EL[i].id, id)) return i;
  return -1;
}

struct Elem { uint8_t code, x, y; };
constexpr int MAX_ELEMS = 72;              // per mode, all three profiles together
struct LayoutRec { uint8_t version; uint8_t n[osd_screens::PROFILES]; Elem e[MAX_ELEMS]; };
struct MetaRec {
  uint8_t version, saved;
  char names[osd_screens::PROFILES][12];
  uint8_t source;                          // 0 phase, 1 fixed (a TX switch isn't wired on this firmware: phase)
  uint8_t fixed;
  uint8_t phaseMap[8];                     // web PHASES order -> profile
};
static_assert(sizeof(LayoutRec) <= store::MAX_PAYLOAD, "layout record");
constexpr uint32_t K_META = 0x314E504F, K_ANA = 0x31414C4F, K_DIG = 0x31444C4F;   // OPN1 OLA1 OLD1
const char* const PHASE_NAMES[8] = {"SAFE", "PAD", "BOOST", "COAST", "APOGEE", "DROGUE", "MAIN", "LANDED"};

MetaRec s_meta;
LayoutRec s_lay[2];                         // 0 analog, 1 digital
int s_override = -1;
char s_msg[33] = "";
uint32_t s_msgMs = 0;

void defaults() {
  memset(&s_meta, 0, sizeof s_meta);
  s_meta.version = 1;
  const char* n[3] = {"Pad", "Flight", "Recovery"};
  for (int i = 0; i < 3; i++) strncpy(s_meta.names[i], n[i], sizeof s_meta.names[i] - 1);
  const uint8_t map[8] = {0, 0, 1, 1, 1, 2, 2, 2};
  memcpy(s_meta.phaseMap, map, 8);
  s_meta.fixed = 1;
  memset(s_lay, 0, sizeof s_lay);
  s_lay[0].version = s_lay[1].version = 1;
}

// Next {...} object of an array, copied into `out`. Returns the position after
// it, or nullptr at the end of the array.
const char* nextObject(const char* p, char* out, size_t cap) {
  while (*p && *p != '{' && *p != ']') p++;
  if (*p != '{') return nullptr;
  const char* e = p;
  int depth = 0;
  bool str = false;
  for (; *e; e++) {
    if (*e == '"' && e[-1] != '\\') str = !str;
    if (str) continue;
    if (*e == '{') depth++;
    else if (*e == '}' && --depth == 0) break;
  }
  if (!*e) return nullptr;
  size_t n = (size_t)(e - p + 1);
  if (n >= cap) n = cap - 1;
  memcpy(out, p, n);
  out[n] = 0;
  return e + 1;
}

// Data
const char* mmss(uint32_t ms, char* b, size_t n) {
  uint32_t s = ms / 1000;
  snprintf(b, n, "%02lu:%02lu", (unsigned long)(s / 60 % 100), (unsigned long)(s % 60));
  return b;
}

void renderEl(int code, char* b, size_t n) {
  const FlightComputer& fc = R.fc;
  const bool m = osd::metric();
  const float k = m ? 1.0f : 3.28084f;
  const char* U = m ? "M" : "FT";
  const float ks = m ? 3.6f : 2.23694f;
  const char* US = m ? "KMH" : "MPH";
  char t[12];
  uint32_t now = millis();
  b[0] = 0;
  switch (code) {
    case E_CRAFT: snprintf(b, n, "%s", settings::get().craftName); break;
    case E_ARMED: snprintf(b, n, "%s", R.armed ? "ARMED" : "SAFE"); break;
    case E_PHASE: snprintf(b, n, "%s", stateName(fc.state())); break;
    case E_ALT: snprintf(b, n, "ALT %.1f%s", fc.altM() * k, U); break;
    case E_VS: snprintf(b, n, "VS %c%.1f", fc.velMs() >= 0 ? '+' : '-', fabsf(fc.velMs()) * k); break;
    case E_MAXALT: snprintf(b, n, "MAX %.0f%s", fc.maxAltM() * k, U); break;
    case E_MAXVEL: snprintf(b, n, "VMAX %.0f%s", fc.maxVelMs() * ks, US); break;
    case E_ACC: {
      float a = sqrtf(fc.lastAcc[0] * fc.lastAcc[0] + fc.lastAcc[1] * fc.lastAcc[1] + fc.lastAcc[2] * fc.lastAcc[2]);
      snprintf(b, n, "ACC %.1fG", a / 9.80665f);
      break;
    }
    case E_TILT: snprintf(b, n, "TILT %.0f", fc.tiltDeg()); break;
    case E_TIMER: snprintf(b, n, "T+%s", mmss(fc.flightTimeMs(now), t, sizeof t)); break;
    case E_CROSS: snprintf(b, n, "-+-"); break;
    case E_VBAT: snprintf(b, n, "%.2fV", R.power.vbat); break;
    case E_CELL: snprintf(b, n, "%.2fV/C", R.power.cells ? R.power.vbat / R.power.cells : R.power.vbat); break;
    // no current sensing with the power board (its CH2 uses the Curr pin)
    case E_CURRENT: if (PDB_ENABLED) snprintf(b, n, "--A"); else snprintf(b, n, "%.2fA", R.power.current); break;
    case E_MAH: if (PDB_ENABLED) snprintf(b, n, "--MAH"); else snprintf(b, n, "%.0fMAH", R.power.mah); break;
    case E_SYS: snprintf(b, n, "SYS ACTIVE"); break;
    case E_RAILS: {
      size_t o = 0;
      for (int ch = 1; ch <= pdb::N && o + 7 < n; ch++)
        o += snprintf(b + o, n - o, o ? " %s%c" : "%s%c", pdb::channel(ch).shortName, pdb::get(ch) ? '*' : '-');
      break;
    }
    case E_PYRO: snprintf(b, n, "PYRO OFF"); break;               // no deployment in this firmware
    case E_REC: if (io::recording()) snprintf(b, n, "*REC %s", mmss(io::recElapsedMs(), t, sizeof t)); else snprintf(b, n, "REC OFF"); break;
    case E_RECTO: snprintf(b, n, "NO TIMEOUT"); break;
    case E_LOG: snprintf(b, n, "LOG %s %u%%", (R.flags() & F_LOGGING) ? "ON " : "OFF", flashlog::usedPercent()); break;
    case E_RSSI: snprintf(b, n, "%dDBM", R.link.rssiDbm); break;
    case E_LQ: snprintf(b, n, "LQ %3u", R.link.lq); break;
    case E_SNR: snprintf(b, n, "SNR %d", R.link.snr); break;
    case E_SATS: snprintf(b, n, "SAT %2u %s", R.gps.sats, !R.gps.fix ? "NO" : R.gps.fixType >= 3 ? "3D" : "2D"); break;
    case E_LAT: snprintf(b, n, "%.7f", R.gps.latE7 * 1e-7); break;
    case E_LON: snprintf(b, n, "%.7f", R.gps.lonE7 * 1e-7); break;
    case E_HOME: snprintf(b, n, "PAD %.0f%s", R.padDistM * k, U); break;
    case E_GSPEED: snprintf(b, n, "SPD %.0f%s", R.gps.speedCms * 0.01f * ks, US); break;
    case E_BTEMP: snprintf(b, n, "%.0fC", fc.baroTempC()); break;
    case E_MCUTEMP: snprintf(b, n, "MCU --"); break;
    case E_CLOCK: snprintf(b, n, "ON %s", mmss(now, t, sizeof t)); break;
    case E_WARN: {
      const char* w[8];
      int nw = 0;
      uint16_t f = R.flags();
      if (f & F_LOW_BATT) w[nw++] = "LOW BATTERY";
      if (!(f & F_BARO_OK)) w[nw++] = "BARO FAIL";
      if (!(f & F_IMU_OK)) w[nw++] = "IMU FAIL";
      if (!(f & F_GPS_PRESENT)) w[nw++] = "NO GPS";
      else if (!(f & F_GPS_FIX) && !fc.inFlight()) w[nw++] = "NO GPS FIX";
      if (f & F_LOG_FULL) w[nw++] = "LOG FULL";
      if (f & F_ACCEL_SAT) w[nw++] = "ACCEL CLIPPED";
      if (f & F_SIM) w[nw++] = "SIMULATION";
      if (nw && (now / 400) % 2 == 0) snprintf(b, n, "%s", w[(now / 1600) % nw]);
      break;
    }
    case E_DEBUG: snprintf(b, n, "LED -"); break;
    case E_DVR: snprintf(b, n, "DVR %c", io::recording() ? '*' : '-'); break;
    case E_MSG: if (s_msg[0] && now - s_msgMs < 4000) snprintf(b, n, "%s", s_msg); break;
    case E_PADDIR: {
      // distance + compass direction from the pad to the rocket: walk that way
      static const char* const C8[8] = {"N", "NE", "E", "SE", "S", "SW", "W", "NW"};
      if ((R.flags() & F_PAD_POS_SET) && R.gps.fix)
        snprintf(b, n, "PAD %.0f%s %s", R.padDistM * k, U, C8[(int)((R.padBearingDeg + 22.5f) / 45.0f) & 7]);
      else snprintf(b, n, "PAD --");
      break;
    }
    case E_APOGEE:
      // appears once apogee is detected, then stays (recovery screen)
      if (fc.apogeeTimeMs() > 0) snprintf(b, n, "APOGEE %.0f%s @%.1fS", fc.maxAltM() * k, U, fc.apogeeTimeMs() * 0.001f);
      break;
    default:
      if (code >= E_RAIL1 && code <= E_RAIL5) {
        int ch = code - E_RAIL1 + 1;
        snprintf(b, n, "%s %s", pdb::channel(ch).shortName, pdb::get(ch) ? "ON" : "OFF");
      }
  }
}

int profileFor(uint8_t phase) {
  if (s_override >= 0) return s_override;
  if (s_meta.source == 1) return s_meta.fixed % osd_screens::PROFILES;
  return s_meta.phaseMap[phase & 7] % osd_screens::PROFILES;
}

// Profile i's elements inside a layout record (they're stored back to back).
const Elem* elemsOf(const LayoutRec& L, int prof, int& count) {
  int off = 0;
  for (int i = 0; i < prof; i++) off += L.n[i];
  count = L.n[prof];
  if (off + count > MAX_ELEMS) count = max(0, MAX_ELEMS - off);
  return L.e + off;
}
}  // namespace

namespace osd_screens {

void begin() {
  defaults();
  MetaRec m;
  if (store::load(K_META, &m, sizeof m) == sizeof m && m.version == 1) {
    s_meta = m;
    for (auto& nm : s_meta.names) nm[sizeof nm - 1] = 0;
  }
  LayoutRec l;
  if (store::load(K_ANA, &l, sizeof l) == sizeof l && l.version == 1) s_lay[0] = l;
  if (store::load(K_DIG, &l, sizeof l) == sizeof l && l.version == 1) s_lay[1] = l;
}

bool hasLayouts() { return s_meta.saved; }
int activeProfile() { return profileFor(msphost::phase()); }
bool overridden() { return s_override >= 0; }
void setOverride(int p) { s_override = (p >= 0 && p < PROFILES) ? p : -1; }
void onArm() { s_override = -1; }
void note(const char* text) {
  strncpy(s_msg, text, sizeof s_msg - 1);
  s_msg[sizeof s_msg - 1] = 0;
  s_msgMs = millis();
}

bool render(OsdCanvas& c, bool analog) {
  if (!s_meta.saved) return false;
  c.clear();
  int count;
  const Elem* e = elemsOf(s_lay[analog ? 0 : 1], activeProfile(), count);
  char b[40];
  for (int i = 0; i < count; i++) {
    if (e[i].code >= E_COUNT || e[i].y >= c.rows()) continue;
    renderEl(e[i].code, b, sizeof b);
    b[min<int>(EL[e[i].code].width, sizeof b - 1)] = 0;
    c.print(e[i].y, e[i].x, b);
  }
  return true;
}

void configJson(JsonOut& j) {
  j.key("layoutsSaved").vbool(s_meta.saved);
  j.key("switching").open('{').key("source").vstr(s_meta.source == 1 ? "fixed" : "phase").key("fixed").vint(s_meta.fixed)
      .key("channel").vint(10).key("phase").open('{');
  for (int i = 0; i < 8; i++) j.key(PHASE_NAMES[i]).vint(s_meta.phaseMap[i]);
  j.close('}').close('}');
  if (!s_meta.saved) return;                // the configurator keeps its own presets until a save
  j.key("profiles").open('[');
  for (int p = 0; p < PROFILES; p++) {
    j.open('{').key("name").vstr(s_meta.names[p]).key("layouts").open('{');
    for (int mode = 0; mode < 2; mode++) {
      j.key(mode ? "digital" : "analog").open('[');
      int count;
      const Elem* e = elemsOf(s_lay[mode], p, count);
      for (int i = 0; i < count; i++)
        if (e[i].code < E_COUNT) j.open('{').key("id").vstr(EL[e[i].code].id).key("x").vint(e[i].x).key("y").vint(e[i].y).close('}');
      j.close(']');
    }
    j.close('}').close('}');
  }
  j.close(']');
}

bool applyJson(const char* js, char* err, size_t cap) {
  MetaRec meta = s_meta;
  LayoutRec lay[2] = {s_lay[0], s_lay[1]};
  const char* sw = jsonFind(js, "switching");
  if (sw && *sw == '{') {
    static char swObj[400];
    nextObject(sw, swObj, sizeof swObj);
    char src[12];
    if (jsonStr(swObj, "source", src, sizeof src)) meta.source = !strcmp(src, "fixed") ? 1 : 0;
    long v;
    if (jsonNum(swObj, "fixed", v)) meta.fixed = (uint8_t)constrain(v, 0, PROFILES - 1);
    for (int i = 0; i < 8; i++) if (jsonNum(swObj, PHASE_NAMES[i], v)) meta.phaseMap[i] = (uint8_t)constrain(v, 0, PROFILES - 1);
  }
  const char* pr = jsonFind(js, "profiles");
  if (pr && *pr == '[') {
    static char prof[3200], lst[3200], el[96];
    lay[0].n[0] = lay[0].n[1] = lay[0].n[2] = 0;
    lay[1].n[0] = lay[1].n[1] = lay[1].n[2] = 0;
    int used[2] = {0, 0}, dropped = 0;
    const char* p = pr + 1;
    for (int pi = 0; pi < PROFILES; pi++) {
      p = nextObject(p, prof, sizeof prof);
      if (!p) break;
      char nm[24];
      if (jsonStr(prof, "name", nm, sizeof nm)) snprintf(meta.names[pi], sizeof meta.names[pi], "%.11s", nm);
      for (int mode = 0; mode < 2; mode++) {
        const char* a = jsonFind(prof, mode ? "digital" : "analog");
        if (!a || *a != '[') continue;
        const char* q = a + 1;
        while ((q = nextObject(q, el, sizeof el))) {
          char id[20];
          long x = 0, y = 0;
          int code = jsonStr(el, "id", id, sizeof id) ? codeOf(id) : -1;
          if (code < 0 || !jsonNum(el, "x", x) || !jsonNum(el, "y", y)) continue;
          if (used[mode] >= MAX_ELEMS) { dropped++; continue; }
          lay[mode].e[used[mode]++] = {(uint8_t)code, (uint8_t)constrain(x, 0, 59), (uint8_t)constrain(y, 0, 21)};
          lay[mode].n[pi]++;
        }
        (void)lst;
      }
    }
    meta.saved = 1;
    if (dropped) snprintf(err, cap, "%d elements over the limit of %d per mode were left out", dropped, MAX_ELEMS);
  }
  s_meta = meta;
  s_lay[0] = lay[0];
  s_lay[1] = lay[1];
  return true;
}

bool save() {
  return store::save(K_META, &s_meta, sizeof s_meta) && store::save(K_ANA, &s_lay[0], sizeof s_lay[0]) &&
         store::save(K_DIG, &s_lay[1], sizeof s_lay[1]);
}

}  // namespace osd_screens
