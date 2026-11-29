#include "osd.h"
#include "board.h"
#include "config.h"
#include "msp.h"
#include "dji_osd.h"
#include "osd_layout.h"
#include "state.h"
#include "bytes.h"
#include "flashlog.h"
#include "io_core.h"
#include <string.h>

using namespace proto;

static HardwareSerial ser(OSD_RX_PIN, OSD_TX_PIN);
static msp::Parser parser;
static OsdCanvas canvas;
static uint32_t s_rowHash[OSD_MAX_ROWS];
static bool s_rowDirty[OSD_MAX_ROWS];
static bool s_needClear = true;
static bool s_needDraw = false;
static uint32_t s_lastRenderMs = 0, s_lastFullMs = 0, s_lastHbMs = 0;
static uint32_t s_lastReqMs = 0;
// diagnostics (console "osd")
static uint32_t s_rxBytes = 0, s_txFrames = 0, s_txDropped = 0;
static uint32_t s_reqCount[256];
static uint8_t s_lastCmds[8];
static uint8_t s_lastCmdN = 0;
static uint8_t s_out[300];       // big enough for MSP_OSD_CONFIG (~140 B)

static bool room(size_t n) { return ser.availableForWrite() >= (int)n; }

static void reply(uint8_t cmd, const uint8_t* p, size_t len) {
    if (len > 255) return;
    size_t n = msp::encode('>', cmd, p, len, s_out, sizeof s_out);
    if (n && room(n)) { ser.write(s_out, n); s_txFrames++; }
    else s_txDropped++;
}

static void fillOsdData(OsdData& d) {
    uint32_t now = millis();
    const FlightComputer& fc = R.fc;
    d.state = (uint8_t)fc.state();
    d.flags = R.flags();
    d.altM = fc.altM();
    d.velMs = fc.velMs();
    d.maxAltM = fc.maxAltM();
    float a = sqrtf(fc.lastAcc[0] * fc.lastAcc[0] + fc.lastAcc[1] * fc.lastAcc[1] + fc.lastAcc[2] * fc.lastAcc[2]);
    d.accG = a / 9.80665f;
    d.tiltDeg = fc.tiltDeg();
    d.vbat = R.power.vbat;
    d.current = R.power.current;
    d.cells = R.power.cells;
    d.cellLowV = CELL_LOW_V;
    d.latE7 = R.gps.latE7;
    d.lonE7 = R.gps.lonE7;
    d.sats = R.gps.sats;
    d.fixType = R.gps.fixType;
    d.gpsAltM = R.gps.altMslCm * 0.01f;
    d.padDistM = R.padDistM;
    d.padBearingDeg = R.padBearingDeg;
    d.flightMs = fc.flightTimeMs(now);
    d.apogeeMs = fc.apogeeTimeMs();
    d.rssiDbm = R.link.rssiDbm;
    d.lq = R.link.lq;
    d.logPct = flashlog::usedPercent();
    d.nowMs = now;
    d.metric = OSD_METRIC;
}

static bool armedForVtx() {
    if (!OSD_ARM_REPORT) return false;
    // Recording (started on arm, stopped on disarm / after landing by the
    // default programs), and never stop the air unit mid-flight.
    return io::recording() || R.fc.inFlight();
}

// ----------------------------------------------------------- MSP requests
static void handleRequest(uint8_t cmd, const uint8_t* p, uint8_t len) {
    uint8_t b[255];
    ByteWriter w(b, sizeof b);
    const GpsState& g = R.gps;
    switch (cmd) {
    case msp::API_VERSION: w.u8(0); w.u8(1); w.u8(46); break;
    case msp::FC_VARIANT: w.bytes("BTFL", 4); break;      // air units key their font off this
    case msp::FC_VERSION: w.u8(4); w.u8(5); w.u8(0); break;
    case msp::BOARD_INFO: w.bytes("FOXE", 4); w.u16(0); w.u8(0); break;
    case msp::NAME: {
        // Stock DJI goggles show the craft name as free text: we cycle it
        // through flight state + altitude, max altitude and warnings.
        OsdData d{};
        fillOsdData(d);
        char n[17];
        djiosd::craftName(d, n, sizeof n);
        w.bytes(n, strlen(n));
        break;
    }
    case msp::OSD_CONFIG: {
        // Element layout for the stock DJI "Custom OSD" (see dji_osd.h)
        size_t len = djiosd::encodeOsdConfig(b, sizeof b, OSD_METRIC, OSD_DJI_HD);
        reply(cmd, b, len);
        return;
    }
    case msp::STATUS:
    case msp::STATUS_EX: {
        uint16_t sensors = (R.imuOk ? 1 : 0) | (R.baroOk ? 2 : 0) | (g.present ? 8 : 0);
        w.u16(1000);               // cycle time us
        w.u16(0);                  // i2c errors
        w.u16(sensors);
        w.u32(armedForVtx() ? 1 : 0);   // flight mode flags, bit0 = ARM
        w.u8(0);                   // pid profile
        if (cmd == msp::STATUS_EX) {
            w.u16(10); w.u8(1); w.u8(0); w.u8(0);   // load, profiles, rate profile, extra flag bytes
            w.u8(0); w.u32(0); w.u8(0);             // arming disable count/flags, config state
        }
        break;
    }
    case msp::RC:
        for (int i = 0; i < 16; i++) w.u16(R.link.rc[i] ? R.link.rc[i] : 1500);
        break;
    case msp::RAW_GPS:
        // Report a fix whenever we have a position, even a last-known one:
        // DJI goggles may blank lat/lon without a fix, and the fix is often
        // lost right at landing - exactly when you need the coordinates.
        // Live-fix status is still visible: satellite count and the
        // "NO GPS FIX" warning in the craft name.
        w.u8((g.fix || g.latE7 != 0 || g.lonE7 != 0) ? 2 : 0);
        w.u8(g.sats);
        w.i32(g.latE7);
        w.i32(g.lonE7);
        w.i16(sat_i16(g.altMslCm / 100.0f));
        w.u16(g.speedCms);
        w.u16(g.headingCdeg / 10);
        w.u16(g.hdopX10 * 10);
        break;
    case msp::COMP_GPS:            // "home" = launch pad
        w.u16(sat_u16(R.padDistM));
        w.i16((int16_t)R.padBearingDeg);
        w.u8(1);
        break;
    case msp::ATTITUDE: {
        float r, pt, y;
        R.fc.ahrs().euler(r, pt, y);
        w.i16(sat_i16(r * 572.958f));
        w.i16(sat_i16(pt * 572.958f));
        w.i16(sat_i16(y * 57.2958f));
        break;
    }
    case msp::ALTITUDE:
        w.i32(sat_i32(R.fc.altM() * 100));
        w.i16(sat_i16(R.fc.velMs() * 100));
        break;
    case msp::ANALOG:
        w.u8(sat_u8(R.power.vbat * 10));
        w.u16(sat_u16(R.power.mah));
        w.u16((uint16_t)(R.link.lq * 1023 / 100));
        w.i16(sat_i16(R.power.current * 100));
        w.u16(sat_u16(R.power.vbat * 100));
        break;
    case msp::BATTERY_STATE:
        w.u8(R.power.cells);
        w.u16(0);
        w.u8(sat_u8(R.power.vbat * 10));
        w.u16(sat_u16(R.power.mah));
        w.u16(sat_u16(R.power.current * 100));
        w.u8(R.power.low ? 1 : 0);
        w.u16(sat_u16(R.power.vbat * 100));
        break;
    case msp::SET_OSD_CANVAS:      // Walksnail / HDZero tell us their grid
        if (len >= 2 && (p[0] != canvas.cols() || p[1] != canvas.rows())) {
            canvas.setSize(p[0], p[1]);
            s_needClear = true;
        }
        break;
    case msp::OSD_CANVAS:
        w.u8(canvas.cols()); w.u8(canvas.rows());
        break;
    default: {
        size_t n = msp::encode('!', cmd, nullptr, 0, s_out, sizeof s_out);   // unsupported
        if (room(n)) ser.write(s_out, n);
        return;
    }
    }
    reply(cmd, b, w.size());
}

// ------------------------------------------------------------- displayport
static void render() {
    OsdData d{};
    fillOsdData(d);
    osdRender(d, canvas);
    for (int r = 0; r < canvas.rows(); r++) {
        uint32_t h = canvas.rowHash(r);
        if (h != s_rowHash[r]) { s_rowHash[r] = h; s_rowDirty[r] = true; }
    }
}

static bool rowBlank(int r) {
    const char* s = canvas.row(r);
    for (int i = 0; s[i]; i++) if (s[i] != ' ') return false;
    return true;
}

// Push as much of the pending screen update as the UART buffer allows.
static void pump() {
    if (s_needClear) {
        size_t n = msp::dpClear(s_out, sizeof s_out);
        if (!room(n)) return;
        ser.write(s_out, n);
        s_needClear = false;
        // After a clear, every non-blank row must be rewritten.
        for (int r = 0; r < canvas.rows(); r++) s_rowDirty[r] = !rowBlank(r);
        s_needDraw = true;
    }
    // Betaflight never sends more than 30 characters in one write string
    // (MSP_OSD_MAX_STRING_LENGTH in io/displayport_msp.c), and DJI air units
    // are built against that, so each row goes out in chunks of <= 30.
    constexpr int DP_CHUNK = 30;
    for (int r = 0; r < canvas.rows(); r++) {
        if (!s_rowDirty[r]) continue;
        const int cols = canvas.cols();
        size_t total = 0;
        for (int c = 0; c < cols; c += DP_CHUNK) total += 4 + 6 + (size_t)min(DP_CHUNK, cols - c);
        if (!room(total)) return;          // whole row or nothing, so rows never half-update
        for (int c = 0; c < cols; c += DP_CHUNK) {
            size_t n = msp::dpWrite(r, c, 0, canvas.row(r) + c, min(DP_CHUNK, cols - c), s_out, sizeof s_out);
            ser.write(s_out, n);
        }
        s_rowDirty[r] = false;
        s_needDraw = true;
    }
    if (s_needDraw) {
        size_t n = msp::dpDraw(s_out, sizeof s_out);
        if (!room(n)) return;
        ser.write(s_out, n);
        s_needDraw = false;
    }
}

namespace osd {

void begin() {
    ser.begin(OSD_BAUD);
    canvas.setSize(OSD_COLS, OSD_ROWS);
    memset(s_rowHash, 0, sizeof s_rowHash);
}

void poll() {
    uint32_t now = millis();
    int budget = 256;
    while (ser.available() && budget--) {
        s_rxBytes++;
        if (parser.feed(ser.read())) {
            s_lastReqMs = now;
            s_reqCount[parser.cmd()]++;
            s_lastCmds[s_lastCmdN++ % 8] = parser.cmd();
            handleRequest(parser.cmd(), parser.payload(), parser.size());
        }
    }

    if (now - s_lastHbMs >= 500) {
        size_t n = msp::dpHeartbeat(s_out, sizeof s_out);
        if (room(n)) {
            ser.write(s_out, n);
            if (OSD_SEND_OPTIONS) {
                n = msp::dpOptions(0, OSD_DP_RESOLUTION, s_out, sizeof s_out);
                if (room(n)) ser.write(s_out, n);
            }
            s_lastHbMs = now;
        }
    }
    if (now - s_lastRenderMs >= 1000 / OSD_REFRESH_HZ) {
        s_lastRenderMs = now;
        render();
        // Periodic full rewrite heals anything the VTX missed (e.g. it booted
        // after us, or a byte was lost).
        if (now - s_lastFullMs > 2000) {
            s_lastFullMs = now;
            for (int r = 0; r < canvas.rows(); r++) s_rowDirty[r] = true;   // rewrite, no flicker
        }
    }
    pump();
}

bool linked() { return s_lastReqMs && millis() - s_lastReqMs < 2000; }

void report(Print& out) {
    uint32_t now = millis();
    out.printf("OSD on %s at %lu baud, mode %s, canvas %dx%d\r\n", OSD_PAD_NAMES, (unsigned long)OSD_BAUD,
               OSD_DJI_HD ? "HD canvas (O3/O4/WTFOS)" : "stock Vista legacy", canvas.cols(), canvas.rows());
    out.printf("air unit -> FC: %lu bytes, %lu good MSP requests, %lu bad\r\n", (unsigned long)s_rxBytes,
               (unsigned long)parser.good, (unsigned long)parser.bad);
    if (s_lastReqMs) out.printf("last request %lu ms ago, linked=%d\r\n", (unsigned long)(now - s_lastReqMs), linked());
    else out.print("no request ever received: check air unit TX -> FC R pad, ground, power, OSD_UART\r\n");
    out.print("requests seen (cmd x count):");
    for (int c = 0; c < 256; c++) if (s_reqCount[c]) out.printf(" %d x%lu", c, (unsigned long)s_reqCount[c]);
    out.print("\r\nrecent:");
    for (uint8_t i = 0; i < 8 && i < s_lastCmdN; i++) out.printf(" %u", s_lastCmds[(s_lastCmdN - 1 - i) % 8]);
    out.printf("\r\nFC -> air unit: %lu replies, %lu dropped (UART buffer full)\r\n", (unsigned long)s_txFrames,
               (unsigned long)s_txDropped);
    if (s_rxBytes && !parser.good) out.print("bytes arrive but never parse: wrong baud, or the air unit's RX/TX swapped\r\n");
}

}  // namespace osd
