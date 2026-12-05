#include "boardcfg.h"
#include "prs_board.h"
#include "json_util.h"
#include "settings_store.h"
#include <string.h>
#include <stdio.h>
#include <ctype.h>

#if __has_include("PeripheralPins.h")
#include "PeripheralPins.h"
#include "pinmap.h"
#define HAVE_PINMAP 1
#endif

namespace {
constexpr uint32_t KIND = 0x31445242;   // "BRD1"
constexpr uint8_t LAYOUT = 1;
using boardcfg::NONE;

boardcfg::Pins s_pins;
BoardUart s_uarts[boardcfg::MAX_UARTS];
char s_padsText[boardcfg::MAX_UARTS][40];
int s_nUarts = 0;
bool s_configured = false;

uint8_t enc(uint32_t arduinoPin) {
  if (arduinoPin == (uint32_t)NC) return NONE;
  PinName p = digitalPinToPinName(arduinoPin);
  return p == NC ? NONE : (uint8_t)(p & 0xFF);
}

#ifdef HAVE_PINMAP
// The USART / UART instance for a board UART id (1 = USART1 ... 8 = UART8).
void* uartInstance(uint8_t id) {
  switch (id) {
#ifdef USART1
    case 1: return USART1;
#endif
#ifdef USART2
    case 2: return USART2;
#endif
#ifdef USART3
    case 3: return USART3;
#endif
#ifdef UART4
    case 4: return UART4;
#endif
#ifdef UART5
    case 5: return UART5;
#endif
#ifdef USART6
    case 6: return USART6;
#endif
#ifdef UART7
    case 7: return UART7;
#endif
#ifdef UART8
    case 8: return UART8;
#endif
    default: return nullptr;
  }
}
#endif

// The pin's alternate (PA_10, PA_10_ALT1, ...) that routes to UART `id`.
PinName uartPin(uint8_t encoded, uint8_t id, bool rx) {
  PinName base = (PinName)encoded;
#ifdef HAVE_PINMAP
  void* want = uartInstance(id);
  if (want) {
    for (uint32_t alt = 0; alt <= 3; alt++) {
      PinName p = (PinName)(base | (alt << 8));
      if (pinmap_peripheral(p, rx ? PinMap_UART_RX : PinMap_UART_TX) == want) return p;
    }
  }
#endif
  return base;
}

void buildUarts() {
  s_nUarts = 0;
  for (const auto& u : s_pins.uarts) {
    if (!u.id || u.rx == NONE || u.tx == NONE) continue;
    char r[5], t[5];
    boardcfg::format(u.rx, r);
    boardcfg::format(u.tx, t);
    snprintf(s_padsText[s_nUarts], sizeof s_padsText[0], "T%u/R%u (UART%u %s/%s)", u.id, u.id, u.id, t, r);
    s_uarts[s_nUarts] = {u.id, uartPin(u.rx, u.id, true), uartPin(u.tx, u.id, false), s_padsText[s_nUarts]};
    s_nUarts++;
  }
}

void clearPins(boardcfg::Pins& p) {
  memset(&p, 0, sizeof p);
  memset(&p.imuSck, NONE, offsetof(boardcfg::Pins, uarts) - offsetof(boardcfg::Pins, imuSck));
  for (auto& u : p.uarts) u = {0, NONE, NONE};
  memset(p.pads, NONE, sizeof p.pads);
  p.version = LAYOUT;
  p.imuAlign = 0;
  p.baroType = 0;
  p.beeperInverted = 0;
  p.ledInverted = 0;
  p.vbatScale = 110;
  p.gpsUart = 0;
}

void defaults() {
  clearPins(s_pins);
#if !defined(BOARD_GENERIC)
  strncpy(s_pins.id, BOARD_ID, sizeof s_pins.id - 1);
  strncpy(s_pins.name, BOARD_LABEL, sizeof s_pins.name - 1);
  s_pins.imuSck = enc(IMU_SPI_SCK); s_pins.imuMiso = enc(IMU_SPI_MISO); s_pins.imuMosi = enc(IMU_SPI_MOSI); s_pins.imuCs = enc(IMU_CS);
  s_pins.imuAlign = IMU_ALIGN_DEFAULT;
  s_pins.baroSda = enc(BARO_SDA); s_pins.baroScl = enc(BARO_SCL);
  s_pins.flashSck = enc(FLASH_SPI_SCK); s_pins.flashMiso = enc(FLASH_SPI_MISO); s_pins.flashMosi = enc(FLASH_SPI_MOSI); s_pins.flashCs = enc(FLASH_CS);
  s_pins.osdSck = enc(OSD_SPI_SCK); s_pins.osdMiso = enc(OSD_SPI_MISO); s_pins.osdMosi = enc(OSD_SPI_MOSI); s_pins.osdCs = enc(OSD_CS);
  s_pins.beeper = enc(BEEPER_PIN); s_pins.led = enc(LED_PIN); s_pins.ledInverted = 1;
  s_pins.vbat = enc(VBAT_ADC_PIN); s_pins.curr = enc(CURR_ADC_PIN);
  s_pins.vbatScale = VBAT_SCALE_DEFAULT;
  struct U { uint8_t id; const char* rx; const char* tx; };
  const U uarts[] = BOARD_DEFAULT_UARTS;
  int i = 0;
  for (const U& u : uarts) if (i < boardcfg::MAX_UARTS) s_pins.uarts[i++] = {u.id, boardcfg::parse(u.rx), boardcfg::parse(u.tx)};
  s_pins.gpsUart = BOARD_DEFAULT_GPS_UART;
  struct P { const char* name; const char* pin; };
  const P pads[] = BOARD_DEFAULT_PADS;
  i = 0;
  for (const P& p : pads) if (i < boardcfg::MAX_PADS) { strncpy(s_pins.padNames[i], p.name, 3); s_pins.pads[i++] = boardcfg::parse(p.pin); }
#endif
}

bool validPin(uint8_t p) { return p == NONE || ((p >> 4) <= 10 && (p & 0x0F) <= 15); }

const char* validate(const boardcfg::Pins& p) {
  const uint8_t* all = &p.imuSck;
  for (size_t i = 0; i < offsetof(boardcfg::Pins, vbatScale) - offsetof(boardcfg::Pins, imuSck); i++) {
    if (&all[i] == &p.imuAlign || &all[i] == &p.baroType || &all[i] == &p.beeperInverted || &all[i] == &p.ledInverted) continue;
    if (!validPin(all[i])) return "a pin is out of range";
  }
  if (p.imuAlign > 8) return "IMU alignment must be 0-8";
  for (const auto& u : p.uarts) if (u.id > 8 || !validPin(u.rx) || !validPin(u.tx)) return "UART ids are 1-8";
  if (p.imuCs != NONE && (p.imuSck == NONE || p.imuMiso == NONE || p.imuMosi == NONE)) return "the IMU needs SCK, MISO, MOSI and CS";
  if (p.flashCs != NONE && (p.flashSck == NONE || p.flashMiso == NONE || p.flashMosi == NONE)) return "the log flash needs SCK, MISO, MOSI and CS";
  if ((p.baroSda == NONE) != (p.baroScl == NONE)) return "the barometer needs both SDA and SCL";
  return nullptr;
}

uint8_t pinField(const char* js, const char* key, uint8_t cur) {
  char v[8];
  if (!jsonStr(js, key, v, sizeof v)) return cur;
  return boardcfg::parse(v);
}
}  // namespace

namespace boardcfg {

void begin() {
  defaults();
  s_configured = !generic();
  Pins saved;
  if (store::load(KIND, &saved, sizeof saved) == sizeof saved && saved.version == LAYOUT && !validate(saved)) {
    s_pins = saved;
    s_configured = saved.id[0] != 0;
  }
  buildUarts();
}

const Pins& get() { return s_pins; }
bool configured() { return s_configured; }
bool generic() {
#if defined(BOARD_GENERIC)
  return true;
#else
  return false;
#endif
}

PinName pinName(uint8_t e) { return e == NONE ? (PinName)NC : (PinName)e; }
uint32_t pin(uint8_t e) { return e == NONE ? (uint32_t)NC : pinNametoDigitalPin((PinName)e); }

uint8_t parse(const char* s) {
  if (!s || toupper(s[0]) != 'P') return NONE;
  char port = (char)toupper(s[1]);
  if (port < 'A' || port > 'K' || !isdigit((unsigned char)s[2])) return NONE;
  int n = atoi(s + 2);
  if (n < 0 || n > 15) return NONE;
  return (uint8_t)(((port - 'A') << 4) | n);
}

void format(uint8_t e, char out[5]) {
  if (e == NONE) { out[0] = 0; return; }
  snprintf(out, 5, "P%c%u", 'A' + (e >> 4), e & 0x0F);
}

bool reserved(uint8_t e) {
  if (e == NONE) return false;
  const Pins& p = s_pins;
  const uint8_t used[] = {p.imuSck, p.imuMiso, p.imuMosi, p.imuCs, p.baroSda, p.baroScl, p.flashSck, p.flashMiso, p.flashMosi,
                          p.flashCs, p.osdSck, p.osdMiso, p.osdMosi, p.osdCs, p.beeper, p.led, p.vbat, p.curr};
  for (uint8_t u : used) if (u == e) return true;
  for (const auto& u : p.uarts) if (u.id && (u.rx == e || u.tx == e)) return true;
  if (e == parse("PA11") || e == parse("PA12")) return true;          // USB
#ifdef BOARD_EXTRA_RESERVED
  const char* const extra[] = BOARD_EXTRA_RESERVED;
  for (const char* x : extra) if (parse(x) == e) return true;
#endif
  return false;
}

int uartCount() { return s_nUarts; }
const BoardUart* uartAt(int i) { return i >= 0 && i < s_nUarts ? &s_uarts[i] : nullptr; }
const BoardUart* uart(uint8_t id) {
  for (int i = 0; i < s_nUarts; i++) if (s_uarts[i].id == id) return &s_uarts[i];
  return nullptr;
}
const BoardUart* gps() { return s_pins.gpsUart ? uart(s_pins.gpsUart) : nullptr; }

bool applyJson(const char* d, char* err, size_t errLen) {
  if (!generic()) { snprintf(err, errLen, "this board's pins are built in"); return false; }
  Pins p = s_pins;
  if (p.version != LAYOUT) clearPins(p);
  char tmp[24];
  if (jsonStr(d, "id", tmp, sizeof p.id)) { for (char* c = tmp; *c; c++) *c = (char)toupper(*c); strcpy(p.id, tmp); }
  if (jsonStr(d, "name", tmp, sizeof p.name)) strcpy(p.name, tmp);
  p.imuSck = pinField(d, "imuSck", p.imuSck); p.imuMiso = pinField(d, "imuMiso", p.imuMiso);
  p.imuMosi = pinField(d, "imuMosi", p.imuMosi); p.imuCs = pinField(d, "imuCs", p.imuCs);
  long v;
  if (jsonNum(d, "imuAlign", v)) p.imuAlign = (uint8_t)constrain(v, 0, 255);
  p.baroSda = pinField(d, "baroSda", p.baroSda); p.baroScl = pinField(d, "baroScl", p.baroScl);
  if (jsonStr(d, "baroType", tmp, sizeof tmp)) {
    p.baroType = 0;
    if (!strcmp(tmp, "SPL06")) p.baroType = 1;
    else if (!strcmp(tmp, "BME280")) p.baroType = 2;
    else if (!strcmp(tmp, "BMP390")) p.baroType = 3;
    else if (!strcmp(tmp, "MS5607")) p.baroType = 4;
    else if (!strcmp(tmp, "BMP585")) p.baroType = 6;
    else for (uint8_t i = 1; i < BARO_COUNT; i++) if (!strcmp(tmp, BARO_NAMES[i])) p.baroType = i;
  }
  p.flashSck = pinField(d, "flashSck", p.flashSck); p.flashMiso = pinField(d, "flashMiso", p.flashMiso);
  p.flashMosi = pinField(d, "flashMosi", p.flashMosi); p.flashCs = pinField(d, "flashCs", p.flashCs);
  p.osdSck = pinField(d, "osdSck", p.osdSck); p.osdMiso = pinField(d, "osdMiso", p.osdMiso);
  p.osdMosi = pinField(d, "osdMosi", p.osdMosi); p.osdCs = pinField(d, "osdCs", p.osdCs);
  p.beeper = pinField(d, "beeper", p.beeper); p.led = pinField(d, "led", p.led);
  p.vbat = pinField(d, "vbat", p.vbat); p.curr = pinField(d, "curr", p.curr);
  bool b;
  if (jsonBool(d, "beeperInverted", b)) p.beeperInverted = b;
  if (jsonBool(d, "ledInverted", b)) p.ledInverted = b;
  if (jsonNum(d, "vbatScale", v)) p.vbatScale = (uint16_t)constrain(v, 10, 1000);
  if (jsonNum(d, "gpsUart", v)) p.gpsUart = (uint8_t)constrain(v, 0, 8);
  if (const char* arr = jsonFind(d, "uarts")) {
    for (auto& u : p.uarts) u = {0, NONE, NONE};
    int i = 0;
    const char* end = strchr(arr, ']');
    for (const char* o = strchr(arr, '{'); o && i < MAX_UARTS && (!end || o < end); o = strchr(o + 1, '{')) {
      if (!jsonNum(o, "id", v)) continue;
      p.uarts[i++] = {(uint8_t)v, pinField(o, "rx", NONE), pinField(o, "tx", NONE)};
    }
  }
  if (const char* arr = jsonFind(d, "pads")) {
    memset(p.pads, NONE, sizeof p.pads);
    memset(p.padNames, 0, sizeof p.padNames);
    int i = 0;
    const char* end = strchr(arr, ']');
    for (const char* o = strchr(arr, '{'); o && i < MAX_PADS && (!end || o < end); o = strchr(o + 1, '{')) {
      char name[8] = "";
      jsonStr(o, "name", name, sizeof name);
      strncpy(p.padNames[i], name, 3);
      p.pads[i++] = pinField(o, "pin", NONE);
    }
  }
  if (!p.id[0]) { snprintf(err, errLen, "give the board an id (its target name)"); return false; }
  if (const char* e = validate(p)) { snprintf(err, errLen, "%s", e); return false; }
  s_pins = p;
  return true;
}

bool save() { return generic() ? store::save(KIND, &s_pins, sizeof s_pins) : true; }

void json(JsonOut& j) {
  const Pins& p = s_pins;
  char t[5];
  auto pin = [&](const char* k, uint8_t e) { format(e, t); j.key(k); if (e == NONE) j.vnull(); else j.vstr(t); };
  j.key("pins").open('{');
  j.key("id").vstr(p.id);
  j.key("name").vstr(p.name);
  j.key("editable").vbool(generic());
  j.key("configured").vbool(s_configured);
  pin("imuSck", p.imuSck); pin("imuMiso", p.imuMiso); pin("imuMosi", p.imuMosi); pin("imuCs", p.imuCs);
  j.key("imuAlign").vint(p.imuAlign);
  pin("baroSda", p.baroSda); pin("baroScl", p.baroScl);
  j.key("baroType").vstr(BARO_NAMES[p.baroType < BARO_COUNT ? p.baroType : 0]);
  pin("flashSck", p.flashSck); pin("flashMiso", p.flashMiso); pin("flashMosi", p.flashMosi); pin("flashCs", p.flashCs);
  pin("osdSck", p.osdSck); pin("osdMiso", p.osdMiso); pin("osdMosi", p.osdMosi); pin("osdCs", p.osdCs);
  pin("beeper", p.beeper); j.key("beeperInverted").vbool(p.beeperInverted);
  pin("led", p.led); j.key("ledInverted").vbool(p.ledInverted);
  pin("vbat", p.vbat); pin("curr", p.curr);
  j.key("vbatScale").vint(p.vbatScale);
  j.key("gpsUart").vint(p.gpsUart);
  j.key("uarts").open('[');
  for (const auto& u : p.uarts) {
    if (!u.id) continue;
    j.open('{').key("id").vint(u.id);
    pin("rx", u.rx);
    pin("tx", u.tx);
    j.close('}');
  }
  j.close(']');
  j.key("pads").open('[');
  for (int i = 0; i < MAX_PADS; i++) {
    if (p.pads[i] == NONE) continue;
    char name[4] = {0};
    memcpy(name, p.padNames[i], 3);
    j.open('{').key("name").vstr(name);
    pin("pin", p.pads[i]);
    j.close('}');
  }
  j.close(']');
  j.close('}');
}

}  // namespace boardcfg
