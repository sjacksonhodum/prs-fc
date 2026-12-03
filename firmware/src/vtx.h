// VTX control over SmartAudio on the VTX UART (settings vtxUart), with a
// Betaflight-style VTX table: bands of 8 frequencies and labelled power levels.
// Band / channel / power come from the configurator (Camera & VTX tab); pit
// mode follows the programs (default: pit at boot and after landing, run on arm).
#pragma once
#include <Arduino.h>

class JsonOut;

namespace vtx {
void begin();
void poll();
bool active();                       // a VTX UART is set
void setPit(bool pit);
void setPowerIndex(uint8_t i);       // index into the power table
bool applyJson(const char* data, char* err, size_t errLen);   // configurator "vtx" section
bool save();
void configJson(JsonOut& j);         // "vtx": {...} for CONFIG_GET
void statusJson(JsonOut& j);         // STATUS "vtx": {...}
}
