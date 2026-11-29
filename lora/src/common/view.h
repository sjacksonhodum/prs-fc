// What both radios know about the rocket (decoded from the FC's frames) and
// the OLED.
#pragma once
#include <Arduino.h>
#include <U8g2lib.h>
#include "rocket_proto.h"

struct RocketView {
    bool haveFast = false, haveStatus = false;
    proto::FastTelemetry f{};
    proto::StatusTelemetry s{};
    uint32_t fastMs = 0, statusMs = 0;
    uint32_t fixMs = 0;                 // last status frame with a GPS fix
    int32_t fixLat = 0, fixLon = 0;     // last good position (kept when the fix is lost)
    uint8_t fixSats = 0;
    static constexpr int NEV = 4;
    char ev[NEV][proto::EVENT_TEXT_LEN + 1] = {};
    uint8_t evCode[NEV] = {};
    int32_t evValue[NEV] = {};
    uint32_t evMs[NEV] = {};
    uint8_t lastEvSeq = 0xFF;
    uint32_t events = 0;

    // Feed one CRSF frame (type + payload). Returns the event code if it was
    // a new event frame, 0 otherwise.
    uint8_t feed(uint8_t type, const uint8_t* p, size_t n);
    const char* stateName() const;
    float altM() const { return f.alt_cm / 100.0f; }
};

extern U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled;

void oledBegin();
void oledPower(bool on);
bool oledIsOn();
// Small helpers. Rows are 10 px (6x10 font, 21 columns).
void oledText(int x, int row, const char* fmt, ...);
void oledBig(int x, int y, const char* fmt, ...);       // 18 px digits
void oledRight(int row, const char* fmt, ...);
const char* ageText(uint32_t ms, char* buf, size_t n);   // "3s", "4m", "2h"

// PRG button: true on a short press.
bool buttonPressed();
