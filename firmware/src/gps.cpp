#include "gps.h"
#include "uart_port.h"
#include "prs_board.h"
#include "settings.h"
#include "config.h"
#include <string.h>
#include <stdlib.h>

#include "boardcfg.h"

// The GPS UART comes from the board config; without one the GPS stays off.
static HardwareSerial* s_ser = nullptr;
static void setBaud(uint32_t b) { if (s_ser) { s_ser->end(); s_ser->begin(b); } }

static uint32_t BAUDS[] = {GPS_BAUD, 115200, 38400, 9600, 57600, 230400};   // [0] = the configured baud
static constexpr int NBAUD = sizeof(BAUDS) / sizeof(BAUDS[0]);

enum Phase { SCAN, SWITCHING, CONFIGURED };
static Phase s_phase = SCAN;
static int s_baudIdx = 0;
static uint32_t s_phaseMs = 0;
static uint32_t s_validInWindow = 0;
static uint32_t s_lastValidMs = 0;
static uint32_t s_lastPvtMs = 0;
static uint32_t s_lastNmeaFixMs = 0;
static uint8_t s_cfgStep = 0;
static uint32_t s_cfgNextMs = 0;
static char s_status[24] = "SCANNING";

// UBX out
static void ubxSend(uint8_t cls, uint8_t id, const uint8_t* p, uint16_t len) {
    uint8_t h[6] = {0xB5, 0x62, cls, id, (uint8_t)(len & 0xFF), (uint8_t)(len >> 8)};
    uint8_t a = 0, b = 0;
    for (int i = 2; i < 6; i++) { a += h[i]; b += a; }
    for (uint16_t i = 0; i < len; i++) { a += p[i]; b += a; }
    s_ser->write(h, 6);
    if (len) s_ser->write(p, len);
    s_ser->write(a);
    s_ser->write(b);
}

// M10 style configuration (CFG-VALSET, RAM layer)
static void valset(uint32_t key, uint32_t val, uint8_t size) {
    uint8_t p[4 + 4 + 4];
    p[0] = 0x00; p[1] = 0x01; p[2] = 0; p[3] = 0;      // version 0, layer RAM
    for (int i = 0; i < 4; i++) p[4 + i] = (key >> (8 * i)) & 0xFF;
    for (int i = 0; i < size; i++) p[8 + i] = (val >> (8 * i)) & 0xFF;
    ubxSend(0x06, 0x8A, p, 8 + size);
}

static void sendBaudChange(uint32_t baud) {
    // M8 and older: CFG-PRT for UART1, UBX+NMEA in/out
    uint8_t prt[20] = {0};
    prt[0] = 1;                                  // port UART1
    uint32_t mode = 0x000008D0;                  // 8N1
    memcpy(&prt[4], &mode, 4);
    memcpy(&prt[8], &baud, 4);
    prt[12] = 0x07; prt[14] = 0x03;              // in: UBX|NMEA|RTCM, out: UBX|NMEA
    ubxSend(0x06, 0x00, prt, 20);
    // M9/M10: CFG-UART1-BAUDRATE
    valset(0x40520001, baud, 4);
    s_ser->flush();
}

// Config is sent one message per call, spaced out, so the loop never stalls.
static bool configStep() {
    switch (s_cfgStep++) {
    case 0: {   // M8: CFG-NAV5 dynModel = 8 (airborne < 4 g)
        uint8_t nav5[36] = {0};
        nav5[0] = 0x01;                          // mask: dyn
        nav5[2] = 8;
        ubxSend(0x06, 0x24, nav5, 36);
        return false;
    }
    case 1: valset(0x20110021, 8, 1); return false;                       // M10 dyn model
    case 2: {   // M8: CFG-RATE
        uint16_t ms = 1000 / settings::get().gpsRateHz;
        uint8_t r[6] = {(uint8_t)(ms & 0xFF), (uint8_t)(ms >> 8), 1, 0, 1, 0};
        ubxSend(0x06, 0x08, r, 6);
        return false;
    }
    case 3: valset(0x30210001, 1000 / settings::get().gpsRateHz, 2); return false;      // M10 rate
    case 4: { uint8_t m[3] = {0x01, 0x07, 1}; ubxSend(0x06, 0x01, m, 3); return false; }  // NAV-PVT on
    case 5: valset(0x20910007, 1, 1); return false;                       // M10 NAV-PVT UART1
    case 6: { uint8_t m[3] = {0xF0, 0x03, 0}; ubxSend(0x06, 0x01, m, 3); return false; }  // GSV off
    case 7: valset(0x209100C5, 0, 1); return false;                       // M10 GSV off
    case 8: { uint8_t m[3] = {0xF0, 0x02, 0}; ubxSend(0x06, 0x01, m, 3); return false; }  // GSA off
    case 9: valset(0x209100C0, 0, 1); return false;                       // M10 GSA off
    default: return true;
    }
}

// Helpers
static uint32_t daysFromCivil(int y, unsigned m, unsigned d) {
    y -= m <= 2;
    const int era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = (unsigned)(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return (uint32_t)(era * 146097 + (int)doe - 719468);
}

// UBX in
static uint8_t u_buf[100];
static uint16_t u_len = 0, u_idx = 0;
static uint8_t u_cls = 0, u_id = 0, u_a = 0, u_b = 0, u_state = 0;

static int32_t le32(const uint8_t* p) { return (int32_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24)); }
static uint16_t le16(const uint8_t* p) { return (uint16_t)(p[0] | (p[1] << 8)); }

static void handlePvt(const uint8_t* p, GpsState& g) {
    uint32_t now = millis();
    s_lastPvtMs = now;
    g.ublox = true;
    uint8_t fixType = p[20];
    bool fixOk = p[21] & 0x01;
    g.sats = p[23];
    bool fix = fixOk && (fixType == 2 || fixType == 3);
    if (fix) {
        g.fixType = fixType;
        g.lonE7 = le32(p + 24);
        g.latE7 = le32(p + 28);
        g.altMslCm = le32(p + 36) / 10;
        int32_t gs = le32(p + 60);                    // mm/s
        g.speedCms = (uint16_t)constrain(gs / 10, 0, 65535);
        int32_t hd = le32(p + 64);                    // 1e-5 deg
        g.headingCdeg = (uint16_t)((hd / 1000) % 36000);
        uint16_t pdop = le16(p + 76);                 // 0.01
        g.hdopX10 = pdop / 10;
        g.lastFixMs = now;
    }
    g.fix = fix;
    if (!fix) g.fixType = 0;
    if ((p[11] & 0x03) == 0x03) {                     // date + time valid
        uint16_t y = le16(p + 4);
        g.unixTime = daysFromCivil(y, p[6], p[7]) * 86400UL + p[8] * 3600UL + p[9] * 60UL + p[10];
    }
}

static bool ubxFeed(uint8_t c, GpsState& g) {
    switch (u_state) {
    case 0: if (c == 0xB5) u_state = 1; return false;
    case 1: u_state = (c == 0x62) ? 2 : 0; return false;
    case 2: u_cls = c; u_a = c; u_b = u_a; u_state = 3; return false;
    case 3: u_id = c; u_a += c; u_b += u_a; u_state = 4; return false;
    case 4: u_len = c; u_a += c; u_b += u_a; u_state = 5; return false;
    case 5:
        u_len |= (uint16_t)c << 8; u_a += c; u_b += u_a; u_idx = 0;
        if (u_len > 512) { u_state = 0; return false; }
        u_state = u_len ? 6 : 7;
        return false;
    case 6:
        if (u_idx < sizeof(u_buf)) u_buf[u_idx] = c;
        u_idx++; u_a += c; u_b += u_a;
        if (u_idx >= u_len) u_state = 7;
        return false;
    case 7: u_state = (c == u_a) ? 8 : 0; return false;
    case 8:
        u_state = 0;
        if (c != u_b) return false;
        if (u_cls == 0x01 && u_id == 0x07 && u_len >= 92) handlePvt(u_buf, g);
        return true;                                  // any valid UBX frame
    }
    u_state = 0;
    return false;
}

// NMEA in
static char n_buf[100];
static uint8_t n_idx = 0;
static bool n_in = false;

static int hexv(char c) { return c >= '0' && c <= '9' ? c - '0' : (c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1); }

static int splitFields(char* s, char* f[], int max) {
    int n = 0;
    f[n++] = s;
    for (char* p = s; *p && n < max; p++) if (*p == ',') { *p = 0; f[n++] = p + 1; }
    return n;
}

static int32_t nmeaCoord(const char* v, const char* hemi) {
    if (!*v) return 0;
    double x = atof(v);
    int deg = (int)(x / 100);
    double minutes = x - deg * 100;
    double d = deg + minutes / 60.0;
    if (*hemi == 'S' || *hemi == 'W') d = -d;
    return (int32_t)(d * 1e7 + (d >= 0 ? 0.5 : -0.5));
}

static void handleNmea(char* s, GpsState& g) {
    // s = "GPGGA,....", checksum already verified and stripped
    char* f[20];
    int n = splitFields(s, f, 20);
    if (strlen(f[0]) < 5) return;
    const char* type = f[0] + 2;
    uint32_t now = millis();
    bool pvtActive = now - s_lastPvtMs < 2000;        // prefer UBX when present
    if (!strcmp(type, "GGA") && n >= 10) {
        int q = atoi(f[6]);
        if (!pvtActive) {
            g.sats = atoi(f[7]);
            g.hdopX10 = (uint16_t)(atof(f[8]) * 10);
            if (q > 0 && *f[2] && *f[4]) {
                g.latE7 = nmeaCoord(f[2], f[3]);
                g.lonE7 = nmeaCoord(f[4], f[5]);
                g.altMslCm = (int32_t)(atof(f[9]) * 100);
                g.fix = true;
                g.fixType = 3;
                g.lastFixMs = now;
                s_lastNmeaFixMs = now;
            } else {
                g.fix = false;
                g.fixType = 0;
            }
        }
    } else if (!strcmp(type, "RMC") && n >= 10 && !pvtActive) {
        if (*f[2] == 'A') {
            g.speedCms = (uint16_t)(atof(f[7]) * 51.4444f);   // knots -> cm/s
            g.headingCdeg = (uint16_t)(atof(f[8]) * 100);
        }
        if (strlen(f[1]) >= 6 && strlen(f[9]) == 6) {
            int hh = (f[1][0] - '0') * 10 + f[1][1] - '0';
            int mm = (f[1][2] - '0') * 10 + f[1][3] - '0';
            int ss = (f[1][4] - '0') * 10 + f[1][5] - '0';
            int dd = (f[9][0] - '0') * 10 + f[9][1] - '0';
            int mo = (f[9][2] - '0') * 10 + f[9][3] - '0';
            int yy = 2000 + (f[9][4] - '0') * 10 + f[9][5] - '0';
            g.unixTime = daysFromCivil(yy, mo, dd) * 86400UL + hh * 3600UL + mm * 60UL + ss;
        }
    }
}

static bool nmeaFeed(char c, GpsState& g) {
    if (c == '$') { n_in = true; n_idx = 0; return false; }
    if (!n_in) return false;
    if (c == '\r' || c == '\n') {
        n_in = false;
        n_buf[n_idx] = 0;
        char* star = strchr(n_buf, '*');
        if (!star || star - n_buf < 6) return false;
        uint8_t cs = 0;
        for (char* p = n_buf; p < star; p++) cs ^= (uint8_t)*p;
        int h1 = hexv(star[1]), h2 = hexv(star[2]);
        if (h1 < 0 || h2 < 0 || cs != (uint8_t)(h1 * 16 + h2)) return false;
        *star = 0;
        handleNmea(n_buf, g);
        return true;
    }
    if (n_idx < sizeof(n_buf) - 1) n_buf[n_idx++] = c;
    else n_in = false;
    return false;
}

// Public
namespace gps {

void begin() {
    BAUDS[0] = settings::boot().gpsBaud;
    const BoardUart* u = boardcfg::gps();
    if (!u) return;
    s_ser = new UartPort(u->rx, u->tx);
    s_ser->begin(BAUDS[0]);
    s_baudIdx = 0;
    s_phase = SCAN;
    s_phaseMs = millis();
    s_validInWindow = 0;
}

void poll(GpsState& g) {
    if (!s_ser) return;
    uint32_t now = millis();
    int budget = 256;                                  // bound work per loop
    while (s_ser->available() && budget--) {
        uint8_t c = s_ser->read();
        bool v = ubxFeed(c, g);
        v |= nmeaFeed((char)c, g);
        if (v) { s_validInWindow++; s_lastValidMs = now; }
    }

    switch (s_phase) {
    case SCAN:
        if (s_validInWindow >= 2) {
            g.baud = BAUDS[s_baudIdx];
            if (settings::get().gpsUblox && g.baud != BAUDS[0]) {
                sendBaudChange(BAUDS[0]);
                delay(20);
                setBaud(BAUDS[0]);
                s_phase = SWITCHING;
            } else {
                s_phase = CONFIGURED;
                s_cfgStep = settings::get().gpsUblox ? 0 : 255;
            }
            s_phaseMs = now;
            s_validInWindow = 0;
        } else if (now - s_phaseMs > 1500) {
            s_baudIdx = (s_baudIdx + 1) % NBAUD;
            setBaud(BAUDS[s_baudIdx]);
            s_phaseMs = now;
            s_validInWindow = 0;
        }
        break;
    case SWITCHING:
        if (s_validInWindow >= 2) {
            g.baud = BAUDS[0];
            s_phase = CONFIGURED;
            s_cfgStep = 0;
            s_phaseMs = now;
        } else if (now - s_phaseMs > 2000) {          // didn't take: rescan
            s_phase = SCAN;
            s_baudIdx = 0;
            setBaud(BAUDS[0]);
            s_phaseMs = now;
            s_validInWindow = 0;
        }
        break;
    case CONFIGURED:
        if (s_cfgStep != 255 && now >= s_cfgNextMs) {
            if (configStep()) s_cfgStep = 255;
            s_cfgNextMs = now + 60;
        }
        if (now - s_lastValidMs > 3000) {             // GPS went silent: rescan
            s_phase = SCAN;
            s_baudIdx = 0;
            setBaud(BAUDS[0]);
            s_phaseMs = now;
            s_validInWindow = 0;
        }
        // Re-push config every 30 s if no UBX PVT arrives (GPS power-cycled).
        if (settings::get().gpsUblox && s_cfgStep == 255 && now - s_lastPvtMs > 30000 && now - s_phaseMs > 30000) {
            s_cfgStep = 0;
            s_phaseMs = now;
        }
        break;
    }

    g.present = (now - s_lastValidMs) < 2000 && s_lastValidMs != 0;
    if (g.fix && now - g.lastFixMs > 2000) { g.fix = false; g.fixType = 0; }
    if (!g.present) { g.fix = false; g.fixType = 0; }

    if (s_phase == SCAN) snprintf(s_status, sizeof s_status, "SCAN %lu", (unsigned long)BAUDS[s_baudIdx]);
    else snprintf(s_status, sizeof s_status, "%s %lu", g.ublox ? "UBX" : "NMEA", (unsigned long)g.baud);
}

const char* statusText() { return s_status; }

}  // namespace gps
