// User settings that the configurator can change without reflashing. Defaults
// come from include/config.h; changes are saved in the MCU's flash
// (settings_store) and survive firmware updates.
//
// Some settings are only read at boot (UARTs, link mode, OSD canvas): after
// changing them, needsReboot() is true until the FC restarts.
#pragma once
#include <stdint.h>
#include <stddef.h>

class JsonOut;

struct FlightConfig;

struct Settings {
  uint16_t version;
  char craftName[16];
  // link and ports (boot)
  uint8_t linkMode;          // LINK_MODE_*
  uint8_t linkUart;          // board UART id
  uint8_t osdUart;           // board UART id, 0 = none
  uint8_t vtxUart;           // SmartAudio UART id, 0 = none
  uint16_t telemetryBps;     // MAVLink downlink budget (bytes/s)
  // receiver switches
  uint8_t armChannel;        // 0 = none, 5..16
  uint8_t findMeChannel;
  uint8_t autoArm;
  // flight detection
  float launchAccelG;
  uint16_t launchHoldMs;
  float launchAltM;
  float burnoutAccelG;
  uint16_t apogeeLockoutMs;
  float landedVelMs;
  uint8_t landedHoldS;
  // battery
  uint8_t cells;             // 0 = autodetect
  float cellLowV;
  uint16_t vbatScale10;      // Betaflight vbat_scale (110 = x11.0)
  // GPS
  uint32_t gpsBaud;
  uint8_t gpsRateHz;
  uint8_t gpsUblox;
  // logging
  uint16_t logRateFlightHz;
  uint16_t logRatePadHz;
  uint16_t logPreMs;
  // DJI MSP OSD canvas (boot)
  uint8_t osdCols, osdRows, osdDjiHd;
};

namespace settings {
void begin();                       // load saved settings (call first in setup)
const Settings& get();              // current values
const Settings& boot();             // values the boot-time modules started with
bool needsReboot();
uint32_t generation();               // changes whenever a setting changes
// Applies a configurator section. false + err on a bad value; nothing is
// changed then. Unknown keys are ignored.
bool applyJson(const char* section, const char* data, char* err, size_t errLen);
bool save();
void restoreDefaults();             // RAM only, until save()
// FlightConfig with the detection thresholds from the settings.
void flightConfig(FlightConfig& fc);
// JSON for the configurator, in its config shape.
void writableJson(JsonOut& j);      // FC_INFO writableSections + writableKeys

// The same settings as MAVLink parameters (names up to 16 characters, values
// as floats). paramSet validates, applies and saves.
int paramCount();
const char* paramName(int i);
float paramGet(int i);
int paramIndex(const char* name);   // -1 if unknown
bool paramSet(int i, float v, char* err, size_t errLen);
}
