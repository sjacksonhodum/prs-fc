// MAVLink 2 on the link UART (LINK_MODE_MAVLINK): for ExpressLRS in MAVLink
// mode, SiK / RFD900 radios, or a ground station on a serial adapter.
//
// Down: HEARTBEAT (phase in custom_mode), SYS_STATUS, ATTITUDE,
// GLOBAL_POSITION_INT, GPS_RAW_INT, VFR_HUD, ALTITUDE, SCALED_PRESSURE,
// BATTERY_STATUS, EXTENDED_SYS_STATE, HOME_POSITION, SYSTEM_TIME,
// NAMED_VALUE_FLOAT/INT (maxima, phase, log use), STATUSTEXT (events).
// Up: COMMAND_LONG / COMMAND_INT (arm, recording, logging, outputs, zero
// altitude, reboot, locator beeper, erase log, simulated flight), the PARAM
// protocol (the configurator's settings), RC_CHANNELS_OVERRIDE (switches) and
// RADIO_STATUS (link quality and flow control). See docs/PROTOCOL.md.
#pragma once
#include <Arduino.h>
#include "rocket_proto.h"

namespace mavlink_link {
constexpr uint8_t SYSID = 1, COMPID = 1;

// Runs a radio command; returns false if refused. Set by link.cpp.
typedef bool (*RunCommand)(const proto::CommandMsg& c);

void begin(RunCommand run);
void rx(uint8_t b, uint32_t nowMs);
// Next frame to send within `budget` bytes, or 0. `kind` names it for stats.
size_t next(uint8_t* out, size_t cap, float budget, uint32_t nowMs, const char*& kind);
void queueEvent(const proto::EventMsg& e);
float budgetScale();       // 0..1 from the radio's RADIO_STATUS txbuf (flow control)
uint32_t errors();
}
