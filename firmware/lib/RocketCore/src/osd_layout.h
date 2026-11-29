// OSD screen composition. Renders rocket data into a character canvas that
// the firmware then streams to the air unit with MSP DisplayPort.
// Pure ASCII (upper-case) so it works with every font: DJI O3/O4 (BF font),
// WTFOS / msp-osd, Walksnail, HDZero.
#pragma once
#include <stdint.h>
#include <stddef.h>

constexpr int OSD_MAX_COLS = 60;
constexpr int OSD_MAX_ROWS = 22;

struct OsdData {
    uint8_t  state;          // proto::FlightState
    uint16_t flags;          // proto status flags
    float    altM, velMs, maxAltM, accG, tiltDeg;
    float    vbat, current;
    uint8_t  cells;          // 0 = unknown
    float    cellLowV;       // warn threshold per cell
    int32_t  latE7, lonE7;
    uint8_t  sats, fixType;
    float    gpsAltM;
    float    padDistM, padBearingDeg;
    uint32_t flightMs;
    uint32_t apogeeMs;       // launch->apogee
    int8_t   rssiDbm;
    uint8_t  lq;
    uint8_t  logPct;
    uint32_t nowMs;          // for blinking
    bool     metric = true;
};

class OsdCanvas {
public:
    void setSize(int cols, int rows);
    void clear();
    void print(int row, int col, const char* s);              // clipped
    void printRight(int row, const char* s, int margin = 0);  // right aligned
    void printCenter(int row, const char* s);
    int cols() const { return cols_; }
    int rows() const { return rows_; }
    const char* row(int r) const { return cells_[r]; }        // NUL terminated
    // Hash of a row (to send only rows that changed)
    uint32_t rowHash(int r) const;
private:
    int cols_ = 53, rows_ = 20;
    char cells_[OSD_MAX_ROWS][OSD_MAX_COLS + 1];
};

void osdRender(const OsdData& d, OsdCanvas& c);
