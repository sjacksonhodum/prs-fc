#include "osd_layout.h"
#include "rocket_proto.h"
#include "geo.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

using namespace proto;

void OsdCanvas::setSize(int cols, int rows) {
    if (cols < 20) cols = 20;
    if (rows < 10) rows = 10;
    if (cols > OSD_MAX_COLS) cols = OSD_MAX_COLS;
    if (rows > OSD_MAX_ROWS) rows = OSD_MAX_ROWS;
    cols_ = cols;
    rows_ = rows;
    clear();
}

void OsdCanvas::clear() {
    for (int r = 0; r < OSD_MAX_ROWS; r++) {
        memset(cells_[r], ' ', OSD_MAX_COLS);
        cells_[r][cols_] = 0;
    }
}

void OsdCanvas::print(int row, int col, const char* s) {
    if (row < 0 || row >= rows_ || !s) return;
    for (int i = 0; s[i]; i++) {
        int c = col + i;
        if (c < 0) continue;
        if (c >= cols_) break;
        char ch = s[i];
        if (ch >= 'a' && ch <= 'z') ch = (char)(ch - 32);   // fonts are upper-case
        if ((unsigned char)ch < 0x20 || (unsigned char)ch > 0x7E) ch = ' ';
        cells_[row][c] = ch;
    }
}

void OsdCanvas::printRight(int row, const char* s, int margin) {
    int n = (int)strlen(s);
    print(row, cols_ - margin - n, s);
}

void OsdCanvas::printCenter(int row, const char* s) {
    int n = (int)strlen(s);
    print(row, (cols_ - n) / 2, s);
}

uint32_t OsdCanvas::rowHash(int r) const {
    uint32_t h = 2166136261u;
    for (int i = 0; i < cols_; i++) h = (h ^ (uint8_t)cells_[r][i]) * 16777619u;
    return h;
}

// ------------------------------------------------------------------ render
static void fmtCoord(char* out, size_t n, const char* label, int32_t e7) {
    // Full 7-decimal precision: this is what you read out to find the rocket.
    long whole = labs((long)(e7 / 10000000));
    long frac = labs((long)(e7 % 10000000));
    snprintf(out, n, "%s %s%ld.%07ld", label, e7 < 0 ? "-" : "", whole, frac);
}

void osdRender(const OsdData& d, OsdCanvas& c) {
    c.clear();
    const bool wide = c.cols() >= 44;
    const int M = 1;                                  // side margin
    const float k = d.metric ? 1.0f : 3.28084f;       // m -> ft
    const char* U = d.metric ? "M" : "FT";
    const bool blink = (d.nowMs / 400) % 2 == 0;
    char b[64];

    FlightState st = (FlightState)d.state;

    // ---- row 0: state + flight clock
    snprintf(b, sizeof b, "[%s]%s", stateName(st), (d.flags & F_ARMED) ? " ARMED" : "");
    c.print(0, M, b);
    if (d.flightMs > 0) {
        snprintf(b, sizeof b, "T+%5.1fS", d.flightMs * 0.001f);
        c.printRight(0, b, M);
    }

    // ---- row 1: link + battery
    if (d.flags & F_LINK) snprintf(b, sizeof b, "LQ%3u %4dDB", d.lq, d.rssiDbm);
    else snprintf(b, sizeof b, "LINK --");
    c.print(1, M, b);
    if (d.cells > 0) snprintf(b, sizeof b, "%4.1fV %3.2fV/C", d.vbat, d.vbat / d.cells);
    else snprintf(b, sizeof b, "%4.1fV", d.vbat);
    c.printRight(1, b, M);

    // ---- row 2: warnings (rotating, blinking) ; SIM is always shown
    const char* warn[10];
    int nw = 0;
    if (d.flags & F_WARM_RESTART) warn[nw++] = "REBOOTED IN FLIGHT";
    if (!(d.flags & F_BARO_OK)) warn[nw++] = "BARO FAIL";
    if (!(d.flags & F_IMU_OK)) warn[nw++] = "IMU FAIL";
    if (d.flags & F_LOW_BATT) warn[nw++] = "LOW BATTERY";
    if (!(d.flags & F_GPS_PRESENT)) warn[nw++] = "NO GPS";
    else if (!(d.flags & F_GPS_FIX)) warn[nw++] = "NO GPS FIX";
    if (!(d.flags & F_FLASH_OK)) warn[nw++] = "NO LOG FLASH";
    else if (d.flags & F_LOG_FULL) warn[nw++] = "LOG FULL";
    if (d.flags & F_ACCEL_SAT) warn[nw++] = "ACCEL CLIPPED";
    if (st == FlightState::PAD && !(d.flags & F_ARMED)) warn[nw++] = "DISARMED";
    if (d.flags & F_SIM) c.printCenter(2, "*** SIMULATION ***");
    else if (nw > 0 && blink) {
        const char* w = warn[(d.nowMs / 1600) % nw];
        snprintf(b, sizeof b, "! %s !", w);
        c.printCenter(2, b);
    }
    if (st == FlightState::CALIBRATING) c.printCenter(3, "HOLD STILL - CALIBRATING");
    if (st == FlightState::LANDED) {
        snprintf(b, sizeof b, "LANDED  MAX %.0f%s", d.maxAltM * k, U);
        c.printCenter(3, b);
    } else if (d.apogeeMs > 0) {
        snprintf(b, sizeof b, "APOGEE %.0f%s @ %.1fS", d.maxAltM * k, U, d.apogeeMs * 0.001f);
        c.printCenter(3, b);
    }

    // ---- flight data (left) and GPS (right)
    char L[6][24], R[6][24];
    int nl = 0, nr = 0;
    snprintf(L[nl++], 24, "ALT  %6.0f%s", d.altM * k, U);
    snprintf(L[nl++], 24, "VS  %+7.1f%s/S", d.velMs * k, U);
    snprintf(L[nl++], 24, "MAX  %6.0f%s", d.maxAltM * k, U);
    snprintf(L[nl++], 24, "ACC  %6.1fG", d.accG);
    snprintf(L[nl++], 24, "TILT %6.1f", d.tiltDeg);

    if (d.flags & F_GPS_FIX) snprintf(R[nr++], 24, "SAT %2u %s", d.sats, d.fixType >= 3 ? "3D" : "2D");
    else snprintf(R[nr++], 24, "SAT %2u NOFIX", d.sats);
    if ((d.flags & F_PAD_POS_SET) && (d.flags & F_GPS_FIX)) {
        snprintf(R[nr++], 24, "DIST %5.0f%s %s", d.padDistM * k, U, compass8(d.padBearingDeg));
        snprintf(R[nr++], 24, "BRG  %03.0f", d.padBearingDeg);
    }
    if (d.flags & F_GPS_FIX) snprintf(R[nr++], 24, "GALT %5.0f%s", d.gpsAltM * k, U);
    if (d.flags & F_FLASH_OK) snprintf(R[nr++], 24, "LOG %3u%%%s", d.logPct, (d.flags & F_LOGGING) ? " REC" : "");

    int top = wide ? 6 : 4;
    if (wide) {
        for (int i = 0; i < nl; i++) c.print(top + i, M, L[i]);
        for (int i = 0; i < nr; i++) c.printRight(top + i, R[i], M);
    } else {
        int r = top;
        for (int i = 0; i < nl; i++) c.print(r++, M, L[i]);
        for (int i = 0; i < nr && r < c.rows() - 3; i++) c.print(r++, M, R[i]);
    }

    // ---- bottom: coordinates (always — last known if fix lost)
    char la[32], lo[32];
    if (d.latE7 != 0 || d.lonE7 != 0) {
        fmtCoord(la, sizeof la, "LAT", d.latE7);
        fmtCoord(lo, sizeof lo, "LON", d.lonE7);
        if (!(d.flags & F_GPS_FIX) && !blink) { la[0] = 0; lo[0] = 0; }   // blink = stale
    } else {
        snprintf(la, sizeof la, "LAT --");
        snprintf(lo, sizeof lo, "LON --");
    }
    if (wide) {
        c.print(c.rows() - 1, M, la);
        c.printRight(c.rows() - 1, lo, M);
    } else {
        c.print(c.rows() - 2, M, la);
        c.print(c.rows() - 1, M, lo);
    }
}
