// USB serial console (115200, any terminal or tools/ground/download_log.py).
// The same port also carries MSP v2 frames from the web configurator
// (msp_host.cpp); the two are told apart by the '$X' frame header.
#pragma once
#include <Arduino.h>
#include "rocket_proto.h"
namespace console {
void poll();
// Run one console line with its output going to `out` (configurator CLI tab).
void execLine(const char* line, Print& out);
}
// Implemented in main.cpp: run a ground command from any source.
bool runCommand(const proto::CommandMsg& c, const char* source);
