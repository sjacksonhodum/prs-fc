// Support for the STOCK DJI FPV system (Caddx Vista / DJI Air Unit with V1/V2
// goggles), which does not understand MSP DisplayPort. Its "Custom OSD" draws
// a fixed set of Betaflight OSD elements itself, at positions it reads from
// the flight controller with MSP_OSD_CONFIG (cmd 84), filling them with data
// from MSP_ANALOG / MSP_RAW_GPS / MSP_ALTITUDE / MSP_COMP_GPS / MSP_NAME.
//
// So for a stock Vista the FC must (1) report an OSD layout in Betaflight's
// format and (2) put any free text it wants shown into the craft name.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include "osd_layout.h"

namespace djiosd {

// Betaflight OSD element indices (osd_items_e) used for the rocket layout.
enum Item : uint8_t {
    EL_RSSI_VALUE = 0, EL_MAIN_BATT_VOLTAGE = 1, EL_CRAFT_NAME = 8, EL_GPS_SPEED = 13, EL_GPS_SATS = 14,
    EL_ALTITUDE = 15, EL_AVG_CELL_VOLTAGE = 22, EL_GPS_LON = 23, EL_GPS_LAT = 24, EL_HOME_DIR = 30,
    EL_HOME_DIST = 31, EL_NUMERICAL_VARIO = 33,
};
constexpr uint8_t ITEM_COUNT = 56;            // Betaflight 4.x element count
constexpr uint16_t VISIBLE = 0x0800;          // OSD profile 1 visible flag

// Betaflight packed position: x in bits 0-4, y in bits 5-9 (30x16 grid).
static inline uint16_t pos(uint8_t x, uint8_t y) { return (uint16_t)((x & 0x1F) | ((y & 0x1F) << 5)) | VISIBLE; }

struct Element { uint8_t item; uint8_t x, y; const char* what; };
// The rocket layout on the 30x16 Betaflight grid (DJI scales it to its screen).
extern const Element LAYOUT[];
extern const size_t LAYOUT_N;

// MSP_OSD_CONFIG reply payload, Betaflight 4.5 (API 1.46) format. Returns length.
//  hd = true : what Betaflight sends when driving a DJI O3 / O4 / WTFOS canvas:
//              flags "MSP DisplayPort device, detected", video system HD. The
//              air unit then shows the FC's own DisplayPort screen.
//  hd = false: stock Caddx Vista / DJI Air Unit: the goggles draw their own
//              widgets at the LAYOUT positions below.
size_t encodeOsdConfig(uint8_t* out, size_t cap, bool metric, bool hd = false);

// Craft-name text for the stock goggles: cycles every 2 s through the flight
// state + altitude, max altitude and any warning. Upper-case, <= 15 chars.
void craftName(const OsdData& d, char* out, size_t n);

// ASCII preview of the stock layout (for docs/tests): rows of 30 chars.
void preview(const OsdData& d, char rows[16][31]);

}  // namespace djiosd
