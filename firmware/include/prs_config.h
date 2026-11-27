#pragma once
// Runtime configuration for the I/O modules. The configurator sends these as
// JSON sections (io, leds, recording.dvr, osd.debugInput, triggers); the MSP
// layer (Stage 1, docs/TEST_PLAN.md) parses JSON into these structs.
#include <stdint.h>

constexpr uint8_t PRS_MAX_IO = 8;
constexpr uint8_t PRS_MAX_LEDS = 64;

enum class OutMode : uint8_t { Switch, Pulse, Pwm };
enum class Pull : uint8_t { None, Up, Down };

struct OutputCfg {
  bool enabled = false;
  char pin[6] = "";
  OutMode mode = OutMode::Switch;
  bool activeHigh = true;
  bool openDrain = false;
  bool bootOn = false;
  uint16_t pulseMs = 500;
  uint8_t dutyPct = 50;
  uint32_t freqHz = 1000;
};

struct InputCfg {
  bool enabled = false;
  char pin[6] = "";
  Pull pull = Pull::Down;
  bool invert = false;
  uint16_t stretchMs = 40;   // keep short blips visible for at least this long
};

struct DvrCfg {
  bool enabled = false;
  char pin[6] = "";
  bool openDrain = true;      // v1: open-drain; v2: push-pull low
  uint16_t pulseMs = 1000;    // hold low this long = one button press
  uint16_t minGapMs = 1200;   // minimum time between presses
  uint16_t logLeadMs = 3000;  // v2: start logging this long after the DVR press
  uint8_t statusInput = 0;    // 1-based GPIO input wired to the DVR REC LED, 0 = none
  bool autoResync = true;
};

enum class LedRole : uint8_t { Off, Solid, Gps, Logging, Pyro, Heartbeat, Phase, Battery, Rail, Input, Dvr };
enum class LedOrder : uint8_t { GRB, RGB, GRBW };

struct LedPixelCfg {
  LedRole role = LedRole::Off;
  uint32_t color = 0xFFFFFF;
  uint8_t param = 1;          // rail id or input id
};

struct LedCfg {
  bool enabled = true;
  char pin[6] = "PA8";
  uint8_t count = 4;
  LedOrder order = LedOrder::GRB;
  uint8_t brightnessPct = 45;
  bool fade = true;   // armed / landed / low-battery effects are Programmer programs
  LedPixelCfg pixels[PRS_MAX_LEDS];
};

enum class DebugStyle : uint8_t { Text, Dot, Bit };
struct DebugInputCfg {
  bool shown = false;         // element is on the active OSD profile
  uint8_t x = 1, y = 6;       // character cell
  uint8_t input = 1;          // 1-based
  char label[8] = "LED";
  DebugStyle style = DebugStyle::Text;
};

struct IoConfig {
  OutputCfg outputs[PRS_MAX_IO];
  InputCfg inputs[PRS_MAX_IO];
  DvrCfg dvr;
  LedCfg leds;
  DebugInputCfg debugInput;
};

// Factory defaults, matching makeDefaults() in web/src/shared/defaults.js.
void prsDefaultIoConfig(IoConfig& c);
