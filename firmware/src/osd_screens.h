// OSD profiles from the configurator's OSD tab (Pad / Flight / Recovery):
// each profile places elements ("alt", "vbat", "gps_lat", ...) at a column /
// row, with one layout for analog (30 columns) and one for digital (53).
// The firmware draws the active profile, chosen by flight phase (or a fixed
// profile), or the one "Show on FC" asked for until the next arm.
//
// Until layouts are saved from the configurator, the built-in rocket screen
// (lib/RocketCore/src/osd_layout.cpp) is shown.
#pragma once
#include <Arduino.h>

class OsdCanvas;
class JsonOut;

namespace osd_screens {
constexpr int PROFILES = 3;
void begin();                              // load saved layouts
bool hasLayouts();
int activeProfile();                       // 0..2
bool overridden();
void setOverride(int profile);             // -1 = back to automatic
void onArm();                              // clears the override
void note(const char* text);               // "message" element: last event, 4 s
// Draws the active profile's layout for this mode into the canvas. Returns
// false (canvas untouched) when no layouts are saved.
bool render(OsdCanvas& c, bool analog);
// Configurator: "profiles" + "switching" of the osd section.
void configJson(JsonOut& j);
bool applyJson(const char* osdSectionJson, char* err, size_t cap);
bool save();
}
