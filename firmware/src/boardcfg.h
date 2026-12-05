// The board's pin map at runtime. The Foxeer H743 build starts from its
// compiled-in pins (include/boards/foxeer_h743.h); generic builds (one per MCU)
// start empty and load the map the configurator wrote, so one firmware covers
// every F4 / F7 / H7 flight controller. See docs/CUSTOM_TARGETS.md.
#pragma once
#include <Arduino.h>

class JsonOut;

// A UART the radio, air unit, SmartAudio or GPS can use.
struct BoardUart { uint8_t id; PinName rx, tx; const char* pads; };

namespace boardcfg {
// Barometer choices for the board config (0 = detect).
constexpr const char* BARO_NAMES[] = {"auto", "DPS310", "BMP280", "BMP388", "MS5611", "LPS22", "BMP581"};
constexpr uint8_t BARO_COUNT = sizeof(BARO_NAMES) / sizeof(BARO_NAMES[0]);

constexpr uint8_t NONE = 0xFF;      // pin not connected
constexpr int MAX_UARTS = 8, MAX_PADS = 10;

// Pins are encoded (port << 4) | number: PA0 = 0x00, PB12 = 0x1C. NONE = unused.
struct Pins {
  uint8_t version;
  char id[20];                       // target id, e.g. "SPEEDYBEE_F405_V4" (empty: not configured)
  char name[24];                     // shown in the configurator
  uint8_t imuSck, imuMiso, imuMosi, imuCs, imuAlign;   // align: 0 board default, 1-8 Betaflight CW0..CW270FLIP
  uint8_t baroSda, baroScl, baroType;                  // baroType: index in boardcfg::BARO_NAMES (0 auto)
  uint8_t flashSck, flashMiso, flashMosi, flashCs;
  uint8_t osdSck, osdMiso, osdMosi, osdCs;             // AT7456E / MAX7456 analog OSD chip
  uint8_t beeper, beeperInverted, led, ledInverted;
  uint8_t vbat, curr;                                  // ADC pins
  uint16_t vbatScale;                                  // default divider (Betaflight vbat_scale)
  struct Uart { uint8_t id, rx, tx; } uarts[MAX_UARTS];
  uint8_t gpsUart;                                     // UART id the GPS is on (0 = none)
  uint8_t pads[MAX_PADS];                              // M1..M8, then LED strip: free pins for the I/O core
  char padNames[MAX_PADS][4];
};

void begin();                      // load (call first in setup)
const Pins& get();
bool configured();                 // pins known: a fixed board, or a generic build with a saved map
bool generic();

// Arduino pin number for an encoded pin, or NC.
uint32_t pin(uint8_t encoded);
PinName pinName(uint8_t encoded);
// "PA4" -> encoded, NONE if empty or bad; and back.
uint8_t parse(const char* s);
void format(uint8_t encoded, char out[5]);
bool reserved(uint8_t encoded);    // used by a sensor, bus or UART: the I/O core keeps off it

int uartCount();
const BoardUart* uartAt(int i);
const BoardUart* uart(uint8_t id);
const BoardUart* gps();

bool applyJson(const char* data, char* err, size_t errLen);   // configurator "board.pins"
bool save();
void json(JsonOut& j);             // "pins": {...}
}

inline const BoardUart* boardUart(uint8_t id) { return boardcfg::uart(id); }
