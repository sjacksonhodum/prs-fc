// PRS power distribution board (rev A), plugged into the
// Foxeer H743's 8-pin ESC connector. Five switched battery outputs and one
// pyro channel, all fail-off (10k pulldowns on the board).
//
//   ESC pin  FC pad  MCU   Board
//   3        M1      PB4   CH4 enable (J40)
//   4        M2      PB5   CH5 enable (J50)
//   5        M3      PB0   CH6 PYRO enable: held LOW, never driven high
//   6        M4      PB1   CH1 enable (J10)
//   7        Curr    PC2   CH2 enable (J20)  (FC current sensing is off)
//   8        R8      PE0   CH3 enable (J30)
//
// Defaults: every channel unnamed, off at power-up and not following
// recording. Names, power-up state and "on while recording" are set in the
// configurator (it asks on first connect, or the Power tab) and saved on the FC.
// No PWM / servo output anywhere: the CH4/CH5 jumpers stay in power mode.
#pragma once
#include <Arduino.h>

class JsonOut;

namespace pdb {
constexpr int N = 5;

struct Channel {
  char name[17];
  char shortName[5];
  uint8_t boot;     // 1 = on at power-up
  uint8_t record;   // 1 = on while recording (DVR, cameras)
};

void earlyInit();                 // first thing in setup(): every pin LOW
void begin();                     // load saved settings, apply power-up states
void set(int ch, bool on);        // ch 1..5
bool get(int ch);
uint8_t mask();                   // bit (ch-1) = on
const Channel& channel(int ch);
const char* padName(int ch);      // "M4 / PB1"
const char* pinName(int ch);      // "PB1"
const char* label(int ch);        // short name, else name, else "CH1"
void onRecording(bool on);        // record-following channels
uint8_t recordChannels();         // how many follow recording
// What follows recording, e.g. "DVR CAM". Empty if none.
void recordList(char* out, size_t cap);

// Configurator: the power.rails array, and saving edits to it.
void railsJson(JsonOut& j);
bool applyRailsJson(const char* json, char* err, size_t cap);
bool save();
}
