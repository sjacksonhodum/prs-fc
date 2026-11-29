#include "dji_osd.h"
#include "bytes.h"
#include "rocket_proto.h"
#include <stdio.h>
#include <string.h>
#include <math.h>

using namespace proto;

namespace djiosd {

const Element LAYOUT[] = {
    {EL_RSSI_VALUE,        1,  1, "link quality"},
    {EL_CRAFT_NAME,        8,  1, "flight state / altitude / max (cycles)"},
    {EL_MAIN_BATT_VOLTAGE, 23, 1, "battery voltage"},
    {EL_GPS_SATS,          1,  2, "satellites"},
    {EL_HOME_DIR,          14, 2, "arrow to the launch pad"},
    {EL_AVG_CELL_VOLTAGE,  23, 2, "cell voltage"},
    {EL_ALTITUDE,          1,  6, "altitude above pad"},
    {EL_HOME_DIST,         22, 6, "distance from pad"},
    {EL_NUMERICAL_VARIO,   1,  7, "vertical speed"},
    {EL_GPS_SPEED,         22, 7, "ground speed"},
    {EL_GPS_LAT,           1,  14, "latitude"},
    {EL_GPS_LON,           16, 14, "longitude"},
};
const size_t LAYOUT_N = sizeof(LAYOUT) / sizeof(LAYOUT[0]);

size_t encodeOsdConfig(uint8_t* out, size_t cap, bool metric, bool hd) {
    // Betaflight src/main/msp/msp.c, case MSP_OSD_CONFIG.
    constexpr uint8_t FLAG_FEATURE = 1 << 0, FLAG_DETECTED = 1 << 5, FLAG_MSP_DEVICE = 1 << 6;
    constexpr uint8_t VIDEO_AUTO = 0, VIDEO_HD = 3;
    ByteWriter w(out, cap);
    w.u8(hd ? (FLAG_FEATURE | FLAG_MSP_DEVICE | FLAG_DETECTED) : FLAG_FEATURE);
    w.u8(hd ? VIDEO_HD : VIDEO_AUTO);
    w.u8(metric ? 1 : 0);           // units: 0 imperial, 1 metric
    w.u8(0);                        // rssi alarm
    w.u16(0);                       // capacity alarm
    w.u8(0);                        // (legacy timer alarm, unused)
    w.u8(ITEM_COUNT);
    w.u16(0);                       // altitude alarm (0 = off)
    for (uint8_t i = 0; i < ITEM_COUNT; i++) {
        uint16_t p = 0;             // hidden
        for (size_t k = 0; k < LAYOUT_N; k++)
            if (LAYOUT[k].item == i) p = pos(LAYOUT[k].x, LAYOUT[k].y);
        w.u16(p);
    }
    w.u8(0);                        // post-flight stats: none
    w.u8(2); w.u16(0); w.u16(0);    // two timers, off
    w.u16(0);                       // legacy enabled warnings
    w.u8(0); w.u32(0);              // warning count + mask
    w.u8(1); w.u8(1);               // OSD profiles: 1, selected 1
    w.u8(0);                        // stick overlay radio mode
    w.u8(24); w.u8(6);              // API 1.43: camera frame width / height (BF defaults)
    w.u16(80);                      // API 1.46: link quality alarm % (BF default)
    return w.overflow() ? 0 : w.size();
}

void craftName(const OsdData& d, char* out, size_t n) {
    FlightState st = (FlightState)d.state;
    const char* warn = nullptr;
    if (d.flags & F_SIM) warn = "SIMULATION";
    else if (d.flags & F_WARM_RESTART) warn = "REBOOTED";
    else if (!(d.flags & F_BARO_OK)) warn = "BARO FAIL";
    else if (!(d.flags & F_IMU_OK)) warn = "IMU FAIL";
    else if (d.flags & F_LOW_BATT) warn = "LOW BATTERY";
    else if (!(d.flags & F_GPS_FIX)) warn = "NO GPS FIX";

    // phases of a 2 s cycle: state+alt always, then max altitude once flying,
    // then the most important warning (if any)
    int phases = 1 + (d.maxAltM > 1.0f ? 1 : 0) + (warn ? 1 : 0);
    int ph = (int)((d.nowMs / 2000) % (uint32_t)phases);
    const float k = d.metric ? 1.0f : 3.28084f;
    const char* u = d.metric ? "M" : "FT";
    if (ph == 0) {
        if (st == FlightState::PAD)
            snprintf(out, n, "PAD %s", (d.flags & F_ARMED) ? "ARMED" : "SAFE");
        else if (st == FlightState::CALIBRATING || st == FlightState::BOOT)
            snprintf(out, n, "CALIBRATING");
        else
            snprintf(out, n, "%s %.0f%s", stateName(st), d.altM * k, u);
    } else if (ph == 1 && d.maxAltM > 1.0f) {
        snprintf(out, n, "MAX %.0f%s", d.maxAltM * k, u);
    } else {
        snprintf(out, n, "%s", warn ? warn : "");
    }
    for (char* c = out; *c; c++) if (*c >= 'a' && *c <= 'z') *c -= 32;
}

void preview(const OsdData& d, char rows[16][31]) {
    for (int r = 0; r < 16; r++) { memset(rows[r], '.', 30); rows[r][30] = 0; }
    char buf[32];
    const float k = d.metric ? 1.0f : 3.28084f;
    for (size_t i = 0; i < LAYOUT_N; i++) {
        const Element& e = LAYOUT[i];
        switch (e.item) {
        case EL_RSSI_VALUE: snprintf(buf, sizeof buf, "%u", d.lq * 99 / 100); break;
        case EL_CRAFT_NAME: craftName(d, buf, 16); break;
        case EL_MAIN_BATT_VOLTAGE: snprintf(buf, sizeof buf, "%.1fV", d.vbat); break;
        case EL_AVG_CELL_VOLTAGE: snprintf(buf, sizeof buf, "%.2fV", d.cells ? d.vbat / d.cells : 0.0f); break;
        case EL_GPS_SATS: snprintf(buf, sizeof buf, "S%u", d.sats); break;
        case EL_HOME_DIR: snprintf(buf, sizeof buf, "^"); break;
        case EL_ALTITUDE: snprintf(buf, sizeof buf, "A%.0f", d.altM * k); break;
        case EL_HOME_DIST: snprintf(buf, sizeof buf, "H%.0f", d.padDistM * k); break;
        case EL_NUMERICAL_VARIO: snprintf(buf, sizeof buf, "V%+.1f", d.velMs * k); break;
        case EL_GPS_SPEED: snprintf(buf, sizeof buf, "%.0fKM/H", 0.0f); break;
        case EL_GPS_LAT: snprintf(buf, sizeof buf, "%.7f", d.latE7 * 1e-7); break;
        case EL_GPS_LON: snprintf(buf, sizeof buf, "%.7f", d.lonE7 * 1e-7); break;
        default: buf[0] = 0;
        }
        for (int c = 0; buf[c] && e.x + c < 30; c++) rows[e.y][e.x + c] = buf[c];
    }
}

}  // namespace djiosd
