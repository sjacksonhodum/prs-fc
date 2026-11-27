#pragma once
// Snapshot of system state that the LED engine and Programmer read.
// Filled once per loop from the flight code.
#include <stdint.h>

enum Phase : uint8_t { PH_SAFE, PH_PAD, PH_BOOST, PH_COAST, PH_APOGEE, PH_DROGUE, PH_MAIN, PH_LANDED };

struct SystemView {
  uint8_t phase = PH_SAFE;
  bool armed = false;
  bool recording = false, logging = false, flashOk = true;
  bool gpsFix = false, gpsSearching = false;
  bool pyroFired = false, pyroLive = false;
  bool imuOk = true, baroOk = true, linkUp = true;
  bool lowBattery = false, systemIdle = false;
  bool dvr = false;
  float vbat = 0, vbatFrac = 1, alt = 0;
  uint8_t rails[8] = {0};   // 0 off, 1 idle, 2 on
  uint8_t inputs = 0;       // stretched GPIO input levels
  uint16_t ch[16] = {0};    // RC channels, us (for switch programs)
};
