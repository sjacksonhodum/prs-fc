#include "pdb.h"
#include "config.h"

#if PDB_ENABLED
#include "json_util.h"
#include "settings_store.h"

namespace {
struct Pin { GPIO_TypeDef* port; uint16_t bit; const char* pin; const char* pad; };
// index 0..4 = CH1..CH5, 5 = pyro (never driven high)
const Pin PINS[6] = {
  {GPIOB, GPIO_PIN_1, "PB1", "M4 / PB1"},
  {GPIOC, GPIO_PIN_2, "PC2", "Curr / PC2"},
  {GPIOE, GPIO_PIN_0, "PE0", "R8 / PE0"},
  {GPIOB, GPIO_PIN_4, "PB4", "M1 / PB4"},
  {GPIOB, GPIO_PIN_5, "PB5", "M2 / PB5"},
  {GPIOB, GPIO_PIN_0, "PB0", "M3 / PB0"},
};
constexpr int PYRO = 5;
constexpr uint32_t KIND = 0x31424450;   // "PDB1"
constexpr uint8_t VERSION = 1;

struct Saved {
  uint8_t version;
  pdb::Channel ch[pdb::N];
};
static_assert(sizeof(Saved) <= store::MAX_PAYLOAD, "pdb settings fit a record");

Saved s_cfg;
uint8_t s_on = 0;

void defaults() {
  memset(&s_cfg, 0, sizeof s_cfg);
  s_cfg.version = VERSION;
  // Unnamed, off at power-up and not following recording: the user names each
  // channel for what is plugged into it (the configurator asks on first
  // connect). Until then the OSD, events and radio call them CH1..CH5.
}

void write(int i, bool on) {
  HAL_GPIO_WritePin(PINS[i].port, PINS[i].bit, on ? GPIO_PIN_SET : GPIO_PIN_RESET);
}

// Printable ASCII without quotes / backslashes, so names are safe in JSON and on the OSD.
void clean(char* s) {
  for (; *s; s++) if (*s < 0x20 || *s > 0x7e || *s == '"' || *s == '\\') *s = '_';
}
}  // namespace

namespace pdb {

void earlyInit() {
  __HAL_RCC_GPIOB_CLK_ENABLE();
  __HAL_RCC_GPIOC_CLK_ENABLE();
  __HAL_RCC_GPIOE_CLK_ENABLE();
  // PC2 is only bonded out as PC2_C on this package: close its analog switch
  // so the GPIO reaches the pad.
  HAL_SYSCFG_AnalogSwitchConfig(SYSCFG_SWITCH_PC2, SYSCFG_SWITCH_PC2_CLOSE);
  for (int i = 0; i < 6; i++) {
    write(i, false);                             // set the level before enabling the driver
    GPIO_InitTypeDef g = {};
    g.Pin = PINS[i].bit;
    g.Mode = GPIO_MODE_OUTPUT_PP;
    g.Pull = GPIO_NOPULL;
    g.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(PINS[i].port, &g);
    write(i, false);
  }
}

void begin() {
  defaults();
  Saved s;
  if (store::load(KIND, &s, sizeof s) == sizeof s && s.version == VERSION) {
    s_cfg = s;
    for (auto& c : s_cfg.ch) { c.name[sizeof c.name - 1] = 0; c.shortName[sizeof c.shortName - 1] = 0; }
  }
  for (int ch = 1; ch <= N; ch++) set(ch, s_cfg.ch[ch - 1].boot);
  write(PYRO, false);
}

void set(int ch, bool on) {
  if (ch < 1 || ch > N) return;
  write(ch - 1, on);
  if (on) s_on |= 1u << (ch - 1);
  else s_on &= ~(1u << (ch - 1));
}

bool get(int ch) { return ch >= 1 && ch <= N && (s_on >> (ch - 1)) & 1; }
uint8_t mask() { return s_on; }
const Channel& channel(int ch) { return s_cfg.ch[(ch < 1 || ch > N) ? 0 : ch - 1]; }
const char* padName(int ch) { return PINS[(ch < 1 || ch > N) ? 0 : ch - 1].pad; }
const char* pinName(int ch) { return PINS[(ch < 1 || ch > N) ? 0 : ch - 1].pin; }

const char* label(int ch) {
  static char fallback[N][4];
  if (ch < 1 || ch > N) return "";
  const Channel& c = s_cfg.ch[ch - 1];
  if (c.shortName[0]) return c.shortName;
  if (c.name[0]) return c.name;
  snprintf(fallback[ch - 1], sizeof fallback[ch - 1], "CH%d", ch);
  return fallback[ch - 1];
}

void onRecording(bool on) {
  for (int ch = 1; ch <= N; ch++) if (s_cfg.ch[ch - 1].record) set(ch, on);
}

uint8_t recordChannels() {
  uint8_t n = 0;
  for (auto& c : s_cfg.ch) n += c.record ? 1 : 0;
  return n;
}

void recordList(char* out, size_t cap) {
  size_t o = 0;
  out[0] = 0;
  for (auto& c : s_cfg.ch) {
    if (!c.record) continue;
    int w = snprintf(out + o, cap - o, o ? " %s" : "%s", label((int)(&c - s_cfg.ch) + 1));
    if (w < 0 || (size_t)w >= cap - o) break;
    o += w;
  }
}

void railsJson(JsonOut& j) {
  j.key("rails").open('[');
  for (int ch = 1; ch <= N; ch++) {
    const Channel& c = s_cfg.ch[ch - 1];
    j.open('{').key("id").vint(ch).key("enabled").vbool(true).key("name").vstr(c.name).key("short").vstr(c.shortName)
        .key("pin").vstr(PINS[ch - 1].pin).key("pad").vstr(PINS[ch - 1].pad).key("mode").vstr("switch")
        .key("activeHigh").vbool(true).key("boot").vstr(c.boot ? "on" : "off").key("record").vbool(c.record)
        .key("nominalA").vint(0).key("idleA").vint(0).key("idleMode").vstr("off").key("idleDuty").vint(0).key("standbyPin").vstr("").key("idleOnSystemIdle").vbool(false)
        .key("on").vbool(get(ch)).close('}');
  }
  j.close(']');
}

// {"rails":[{"id":1,"name":"Video TX","short":"VTX","boot":"on","record":false,...},...]}  (example)
// Only name, short, boot and record are taken; pins are fixed by the board.
bool applyRailsJson(const char* js, char* err, size_t cap) {
  const char* p = jsonFind(js, "rails");
  if (!p || *p != '[') { snprintf(err, cap, "expected power.rails"); return false; }
  Saved next = s_cfg;
  p++;
  while (*p) {
    while (*p && *p != '{' && *p != ']') p++;
    if (*p != '{') break;
    // one object: copy it out so the flat key lookup can't wander into the next
    const char* e = p;
    int depth = 0;
    bool inStr = false;
    for (; *e; e++) {
      if (*e == '"' && e[-1] != '\\') inStr = !inStr;
      if (inStr) continue;
      if (*e == '{') depth++;
      else if (*e == '}' && --depth == 0) break;
    }
    if (!*e) break;
    char obj[512];
    size_t n = (size_t)(e - p + 1) < sizeof obj - 1 ? (size_t)(e - p + 1) : sizeof obj - 1;
    memcpy(obj, p, n);
    obj[n] = 0;
    p = e + 1;
    long id = 0;
    if (!jsonNum(obj, "id", id) || id < 1 || id > N) continue;
    Channel& c = next.ch[id - 1];
    char buf[24];
    if (jsonStr(obj, "name", buf, sizeof buf)) { snprintf(c.name, sizeof c.name, "%.16s", buf); clean(c.name); }
    if (jsonStr(obj, "short", buf, sizeof buf)) { snprintf(c.shortName, sizeof c.shortName, "%.4s", buf); clean(c.shortName); }
    if (jsonStr(obj, "boot", buf, sizeof buf)) c.boot = !strcmp(buf, "on");
    const char* r = jsonFind(obj, "record");
    if (r) c.record = !strncmp(r, "true", 4);
  }
  s_cfg = next;
  return true;
}

bool save() { return store::save(KIND, &s_cfg, sizeof s_cfg); }

}  // namespace pdb

#else  // no power board on this build: nothing to switch

namespace pdb {
static const Channel kNone = {"", "", 0, 0};
void earlyInit() {}
void begin() {}
void set(int, bool) {}
bool get(int) { return false; }
uint8_t mask() { return 0; }
const Channel& channel(int) { return kNone; }
const char* padName(int) { return ""; }
const char* pinName(int) { return ""; }
const char* label(int) { return ""; }
void onRecording(bool) {}
uint8_t recordChannels() { return 0; }
void recordList(char* out, size_t cap) { if (cap) out[0] = 0; }
void railsJson(JsonOut&) {}
bool applyRailsJson(const char*, char* err, size_t cap) { snprintf(err, cap, "no power board on this build"); return false; }
bool save() { return true; }
}

#endif
