#include "view.h"
#include "board.h"
#include "crsf.h"
#include <stdarg.h>

using namespace proto;

uint8_t RocketView::feed(uint8_t type, const uint8_t* p, size_t n) {
    if (type != crsf::T_CUSTOM || n < 1) return 0;
    uint32_t now = millis();
    switch (p[0]) {
    case SUB_FAST:
        if (decodeFast(p, n, f)) { haveFast = true; fastMs = now; }
        break;
    case SUB_STATUS:
        if (decodeStatus(p, n, s)) {
            haveStatus = true;
            statusMs = now;
            if (s.fix_type >= 2 && (s.lat_e7 || s.lon_e7)) {
                fixMs = now;
                fixLat = s.lat_e7;
                fixLon = s.lon_e7;
                fixSats = s.sats;
            }
        }
        break;
    case SUB_EVENT: {
        EventMsg e;
        if (!decodeEvent(p, n, e)) break;
        // The FC sends each event ~3 times; keep one.
        if (e.seq == lastEvSeq && events) break;
        lastEvSeq = e.seq;
        events++;
        for (int i = NEV - 1; i > 0; i--) {
            memcpy(ev[i], ev[i - 1], sizeof ev[i]);
            evCode[i] = evCode[i - 1];
            evValue[i] = evValue[i - 1];
            evMs[i] = evMs[i - 1];
        }
        strncpy(ev[0], e.text, sizeof ev[0] - 1);
        ev[0][sizeof ev[0] - 1] = 0;
        evCode[0] = e.code;
        evValue[0] = e.value;
        evMs[0] = now;
        return e.code;
    }
    }
    return 0;
}

const char* RocketView::stateName() const {
    return haveFast ? proto::stateName((FlightState)f.state) : "----";
}

// ------------------------------------------------------------------ OLED
U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled(U8G2_R0, PIN_OLED_RST, PIN_OLED_SCL, PIN_OLED_SDA);
static bool s_on = true;

void oledBegin() {
    pinMode(PIN_VEXT, OUTPUT);
    digitalWrite(PIN_VEXT, LOW);   // Vext on: powers the OLED
    delay(50);
    oled.setBusClock(700000);
    oled.begin();
    oled.setContrast(255);
    oled.setFontPosTop();
    pinMode(PIN_BUTTON, INPUT_PULLUP);
}

void oledPower(bool on) {
    s_on = on;
    oled.setPowerSave(on ? 0 : 1);
}
bool oledIsOn() { return s_on; }

static void vtext(int x, int y, const char* fmt, va_list ap) {
    char buf[40];
    vsnprintf(buf, sizeof buf, fmt, ap);
    oled.drawStr(x, y, buf);
}

void oledText(int x, int row, const char* fmt, ...) {
    oled.setFont(u8g2_font_6x10_tf);
    va_list ap;
    va_start(ap, fmt);
    vtext(x, row * 10 + 2, fmt, ap);
    va_end(ap);
}

void oledRight(int row, const char* fmt, ...) {
    char buf[40];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    oled.setFont(u8g2_font_6x10_tf);
    oled.drawStr(128 - oled.getStrWidth(buf), row * 10 + 2, buf);
}

void oledBig(int x, int y, const char* fmt, ...) {
    oled.setFont(u8g2_font_logisoso18_tf);
    va_list ap;
    va_start(ap, fmt);
    vtext(x, y, fmt, ap);
    va_end(ap);
}

const char* ageText(uint32_t ms, char* buf, size_t n) {
    uint32_t s = ms / 1000;
    if (s < 100) snprintf(buf, n, "%lus", (unsigned long)s);
    else if (s < 6000) snprintf(buf, n, "%lum", (unsigned long)(s / 60));
    else snprintf(buf, n, "%luh", (unsigned long)(s / 3600));
    return buf;
}

bool buttonPressed() {
    static bool was = false;
    static uint32_t downMs = 0;
    bool down = digitalRead(PIN_BUTTON) == LOW;
    bool fire = false;
    if (down && !was) downMs = millis();
    if (!down && was && millis() - downMs > 30) fire = true;
    was = down;
    return fire;
}
