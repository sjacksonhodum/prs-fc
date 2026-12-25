#include "vtx.h"
#include "uart_port.h"
#include "prs_board.h"
#include "settings.h"
#include "boardcfg.h"
#include "settings_store.h"
#include "json_util.h"
#include "smartaudio.h"
#include <string.h>

namespace {
constexpr uint32_t KIND = 0x31585456;   // "VTX1"
constexpr uint8_t LAYOUT = 1, MAX_BANDS = 6, MAX_POWERS = 8;

struct Band { char name[8]; char letter; uint16_t freq[8]; } __attribute__((packed));
struct Power { char label[4]; uint16_t value; } __attribute__((packed));
struct Config {
  uint8_t version, enabled, band, channel, power, nBands, nPowers, pad;
  Band bands[MAX_BANDS];
  Power powers[MAX_POWERS];
} __attribute__((packed));
static_assert(sizeof(Config) <= store::MAX_PAYLOAD, "VTX config must fit a settings record");

Config s_cfg;
HardwareSerial* s_ser = nullptr;
sa::Parser s_parser;
sa::Settings s_have;
bool s_linked = false, s_wantPit = false, s_pitKnown = false;
uint32_t s_lastGetMs = 0, s_waitUntil = 0, s_lastRxMs = 0;
uint8_t s_pending = 0;                  // command awaiting a response
uint8_t s_tries = 0;

const Band FACTORY[] = {
  {"BAND_A", 'A', {5865, 5845, 5825, 5805, 5785, 5765, 5745, 5725}},
  {"BAND_B", 'B', {5733, 5752, 5771, 5790, 5809, 5828, 5847, 5866}},
  {"BAND_E", 'E', {5705, 5685, 5665, 5645, 5885, 5905, 5925, 5945}},
  {"FATSHRK", 'F', {5740, 5760, 5780, 5800, 5820, 5840, 5860, 5880}},
  {"RACE", 'R', {5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917}},
  {"LOWRACE", 'L', {5362, 5399, 5436, 5473, 5510, 5547, 5584, 5621}},
};
// SmartAudio's built-in channel table covers bands A, B, E, F, R in this order.
int factoryIndex(char letter) {
  const char* order = "ABEFR";
  const char* p = strchr(order, letter);
  return p && letter ? (int)(p - order) : -1;
}

void defaults() {
  memset(&s_cfg, 0, sizeof s_cfg);
  s_cfg.version = LAYOUT;
  s_cfg.enabled = 1;
  s_cfg.band = 4;                          // R
  s_cfg.channel = 0;                       // R1
  s_cfg.nBands = MAX_BANDS;
  memcpy(s_cfg.bands, FACTORY, sizeof FACTORY);
  const Power p[] = {{"25", 0}, {"200", 1}, {"500", 2}, {"800", 3}};   // SmartAudio 2.0 indexes
  s_cfg.nPowers = 4;
  memcpy(s_cfg.powers, p, sizeof p);
}

uint16_t wantFreq() {
  if (s_cfg.band >= s_cfg.nBands || s_cfg.channel > 7) return 0;
  return s_cfg.bands[s_cfg.band].freq[s_cfg.channel];
}

void send(uint8_t cmd, const uint8_t* payload, uint8_t len, uint32_t now) {
  uint8_t buf[16];
  size_t n = sa::request(buf, cmd, payload, len);
  s_ser->enableHalfDuplexRx();             // drop anything stale first
  while (s_ser->available()) s_ser->read();
  s_ser->write(buf, n);
  s_ser->flush();
  s_ser->enableHalfDuplexRx();
  s_parser.reset();
  s_pending = cmd;
  s_waitUntil = now + 250;
}

// What still differs between the wanted and the VTX's reported settings.
bool nextChange(uint32_t now) {
  if (!s_linked || !s_cfg.enabled) return false;
  const Band& b = s_cfg.bands[s_cfg.band < s_cfg.nBands ? s_cfg.band : 0];
  int fi = factoryIndex(b.letter);
  uint16_t f = wantFreq();
  if (f && s_have.freqMHz != f) {
    // Factory bands go by channel number; anything else by frequency (v2+).
    if (fi >= 0 && b.freq[s_cfg.channel] == FACTORY[fi].freq[s_cfg.channel]) {
      uint8_t ch = (uint8_t)(fi * 8 + s_cfg.channel);
      send(sa::SET_CHANNEL, &ch, 1, now);
    } else if (s_have.version >= 2) {
      uint8_t p[2] = {(uint8_t)(f >> 8), (uint8_t)(f & 0xFF)};
      send(sa::SET_FREQ, p, 2, now);
    } else {
      return false;
    }
    return true;
  }
  if (s_cfg.power < s_cfg.nPowers) {
    uint8_t want = (uint8_t)s_cfg.powers[s_cfg.power].value;
    if (s_have.power != want) {
      uint8_t v = s_have.version == 3 ? (uint8_t)(want | 0x80) : want;   // SA 2.1 takes dBm with bit 7 set
      send(sa::SET_POWER, &v, 1, now);
      return true;
    }
  }
  if (s_have.version >= 2 && s_pitKnown && s_have.pit() != s_wantPit) {
    uint8_t m = sa::MODE_UNLOCKED | (s_wantPit ? (sa::MODE_PIT | sa::MODE_PIT_IN_RANGE) : 0);
    send(sa::SET_MODE, &m, 1, now);
    return true;
  }
  return false;
}
}  // namespace

namespace vtx {

void begin() {
  defaults();
  Config saved;
  if (store::load(KIND, &saved, sizeof saved) == sizeof saved && saved.version == LAYOUT) s_cfg = saved;
  const BoardUart* u = boardUart(settings::boot().vtxUart);
  if (!u) return;
  s_ser = new UartPort(u->tx);       // one wire: half duplex on the TX pin
  s_ser->begin(4800, SERIAL_8N2);
  s_ser->enableHalfDuplexRx();
}

bool active() { return s_ser != nullptr; }

void setPit(bool pit) { s_wantPit = pit; s_pitKnown = true; }

void setPowerIndex(uint8_t i) { if (i < s_cfg.nPowers) s_cfg.power = i; }

void poll() {
  if (!s_ser) return;
  uint32_t now = millis();
  while (s_ser->available()) {
    if (!s_parser.push((uint8_t)s_ser->read())) continue;
    s_lastRxMs = now;
    sa::Settings got;
    if (sa::decodeSettings(s_parser.cmd(), s_parser.data(), s_parser.len(), got)) {
      s_have = got;
      s_linked = true;
    }
    s_pending = 0;
    s_tries = 0;
  }
  if (s_pending && now < s_waitUntil) return;
  if (s_pending) {                          // no answer
    s_pending = 0;
    if (++s_tries >= 3) { s_linked = false; s_tries = 0; }
  }
  // Re-read after a change, and every 10 s to notice a VTX that power-cycled.
  bool changed = nextChange(now);
  if (changed) { s_lastGetMs = 0; return; }
  if (now - s_lastGetMs > (s_linked ? 10000u : 2000u)) {
    s_lastGetMs = now;
    send(sa::GET_SETTINGS, nullptr, 0, now);
  }
}

bool applyJson(const char* data, char* err, size_t errLen) {
  Config c = s_cfg;
  bool b;
  if (jsonBool(data, "enabled", b)) c.enabled = b;
  long v;
  if (jsonNum(data, "channel", v)) c.channel = (uint8_t)constrain(v - 1, 0, 7);
  if (jsonNum(data, "power", v)) c.power = (uint8_t)constrain(v, 0, MAX_POWERS - 1);
  if (const char* t = jsonFind(data, "table")) {
    if (const char* bands = jsonFind(t, "bands")) {
      uint8_t n = 0;
      const char* end = jsonFind(t, "powers");
      for (const char* p = strchr(bands, '{'); p && n < MAX_BANDS && (!end || p < end); p = strchr(p + 1, '{')) {
        Band bd{};
        char tmp[8] = "";
        jsonStr(p, "name", tmp, sizeof tmp);
        strncpy(bd.name, tmp, sizeof bd.name);
        if (jsonStr(p, "letter", tmp, sizeof tmp)) bd.letter = tmp[0];
        const char* f = jsonFind(p, "freqs");
        if (!f || *f != '[') continue;
        f++;
        for (int i = 0; i < 8; i++) {
          long x = strtol(f, (char**)&f, 10);
          if (x && (x < 4900 || x > 6100)) { snprintf(err, errLen, "VTX frequency %ld MHz out of range", x); return false; }
          bd.freq[i] = (uint16_t)x;
          while (*f == ' ' || *f == ',') f++;
          if (*f == ']') break;
        }
        c.bands[n++] = bd;
      }
      if (n) c.nBands = n;
    }
    if (const char* pw = jsonFind(t, "powers")) {
      uint8_t n = 0;
      const char* endArr = strchr(pw, ']');           // power objects hold no arrays
      for (const char* p = strchr(pw, '{'); p && n < MAX_POWERS && (!endArr || p < endArr); p = strchr(p + 1, '{')) {
        Power po{};
        char tmp[8] = "";
        jsonStr(p, "label", tmp, sizeof tmp);
        strncpy(po.label, tmp, sizeof po.label);
        if (jsonNum(p, "value", v)) po.value = (uint16_t)constrain(v, 0, 255);
        c.powers[n++] = po;
      }
      if (n) c.nPowers = n;
    }
  }
  char letter[4];
  if (jsonStr(data, "band", letter, sizeof letter)) {
    for (uint8_t i = 0; i < c.nBands; i++) if (c.bands[i].letter == letter[0]) c.band = i;
  }
  if (c.band >= c.nBands) c.band = 0;
  if (c.power >= c.nPowers) c.power = 0;
  s_cfg = c;
  return true;
}

bool save() { return store::save(KIND, &s_cfg, sizeof s_cfg); }

void configJson(JsonOut& j) {
  j.key("vtx").open('{');
  j.key("protocol").vstr(active() ? "smartaudio" : "none");
  j.key("enabled").vbool(s_cfg.enabled);
  char letter[2] = {s_cfg.bands[s_cfg.band].letter, 0};
  j.key("band").vstr(letter);
  j.key("channel").vint(s_cfg.channel + 1);
  j.key("power").vint(s_cfg.power);
  j.key("table").open('{').key("bands").open('[');
  for (uint8_t i = 0; i < s_cfg.nBands; i++) {
    const Band& b = s_cfg.bands[i];
    char name[9] = {0}, l[2] = {b.letter, 0};
    memcpy(name, b.name, 8);
    j.open('{').key("name").vstr(name).key("letter").vstr(l).key("freqs").open('[');
    for (int k = 0; k < 8; k++) j.vint(b.freq[k]);
    j.close(']').close('}');
  }
  j.close(']').key("powers").open('[');
  for (uint8_t i = 0; i < s_cfg.nPowers; i++) {
    char label[5] = {0};
    memcpy(label, s_cfg.powers[i].label, 4);
    j.open('{').key("label").vstr(label).key("value").vint(s_cfg.powers[i].value).close('}');
  }
  j.close(']').close('}');
  j.close('}');
}

void statusJson(JsonOut& j) {
  j.open('{');
  j.key("linked").vbool(s_linked);
  j.key("version").vint(s_have.version);
  j.key("freq").vint(s_have.freqMHz);
  j.key("power").vint(s_have.power);
  j.key("pit").vbool(s_have.pit());
  j.key("wantPit").vbool(s_wantPit);
  j.close('}');
}

}  // namespace vtx
