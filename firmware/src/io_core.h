// I/O core glue: motor-pad GPIO, edge-captured inputs, the DVR trigger, the
// NeoPixel engine and the Programmer, driven from the flight core's state.
// Configuration comes from the compiled defaults (src/config_defaults.cpp),
// which mirror makeDefaults() in web/src/shared/defaults.js.
#pragma once
#include <Arduino.h>
#include "prs_state.h"
#include "logic/programmer.h"

namespace io {
void begin();
void poll(uint32_t nowMs);                 // after the flight core has run this loop
void emit(Ev e, int32_t p0 = 0);           // flight / link events into the Programmer

bool recording();
void setRecording(bool on);
// Called on every recording start / stop (main.cpp: power-board channels, report).
void onRecordingChange(void (*fn)(bool on));
uint32_t recElapsedMs();

uint8_t inputMask();
uint8_t outputMask();
uint8_t dvrBits();
uint32_t inputEdges(uint8_t id);
const SystemView& view();

// Configurator COMMANDs handled by the I/O core: gpio, dvr, led, record.
// Returns false if `cmd` isn't one of them. `msg` gets a short result.
bool command(const char* cmd, const char* json, bool& ok, char* msg, size_t cap);
}
