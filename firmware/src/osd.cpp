#include "osd_analog.h"
#include "uart_port.h"
#include "osd_screens.h"
#include "settings_store.h"
#include "json_util.h"
#include "osd.h"
#include "prs_board.h"
#include "config.h"
#include "msp.h"
#include "dji_osd.h"
#include "osd_layout.h"
#include "state.h"
#include "bytes.h"
#include "flashlog.h"
#include "io_core.h"
#include "settings.h"
#include "boardcfg.h"
#include <string.h>

using namespace proto;

// The air unit's UART comes from the settings; without one, writes go nowhere.
class NullSerial : public Stream {
 public:
  int available() override { return 0; }
  int read() override { return -1; }
  int peek() override { return -1; }
  size_t write(uint8_t) override { return 1; }
  size_t write(const uint8_t*, size_t n) override { return n; }
  int availableForWrite() override { return 1024; }
};
static NullSerial s_null;
static Stream* s_port = &s_null;
#define ser (*s_port)
static OsdCanvas acanvas;                       // analog overlay, 30 x 16 / 13
static uint32_t s_lastAnalogMs = 0;
struct OsdSaved { uint8_t version, mode, system, metric; };   // mode 0 digital, 1 analog
static OsdSaved s_set = {1, 0, 0, OSD_METRIC};
static constexpr uint32_t OSD_KIND = 0x3144534F;            // "OSD1"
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

// MSP_DP_OPTIONS resolution code for the canvas (ArduPilot AP_OSD_MSP_DisplayPort).
static bool s_sendOptions = OSD_SEND_OPTIONS;   // console "osd options on|off"
static int s_resOverride = -1;                  // console "osd res N", -1 = from canvas

static uint8_t dpResolution() {
    if (s_resOverride >= 0) return (uint8_t)s_resOverride;
    if (canvas.cols() == 53 && canvas.rows() == 20) return 3;   // DJI O3 / O4 HD
    if (canvas.cols() == 60 && canvas.rows() == 22) return 2;   // WTFOS HD
    if (canvas.cols() == 50 && canvas.rows() == 18) return 1;
    return 0;                                                   // 30 x 16 SD
}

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
    d.cellLowV = settings::get().cellLowV;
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
    d.metric = s_set.metric;
}

static bool armedForVtx() {
    if (!OSD_ARM_REPORT) return false;
    // Recording (started on arm, stopped on disarm / after landing by the
    // default programs), and never stop the air unit mid-flight.
    return io::recording() || R.fc.inFlight();
}

// MSP requests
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
        size_t len = djiosd::encodeOsdConfig(b, sizeof b, OSD_METRIC, settings::boot().osdDjiHd);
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

// Displayport
static void render() {
    OsdData d{};
    fillOsdData(d);
    // The configurator's profile for this phase, or the built-in rocket screen
    if (!osd_screens::render(canvas, false)) osdRender(d, canvas);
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
    // Screen transaction, ArduPilot order: options, clear, rows, heartbeat, draw.
    // The air unit shows nothing new until draw, so clear + rewrite doesn't flicker.
    if (s_needClear) {
        uint8_t opt[16];
        size_t no = s_sendOptions ? msp::dpOptions(0, dpResolution(), opt, sizeof opt) : 0;
        size_t n = msp::dpClear(s_out, sizeof s_out);
        if (!room(n + no)) return;
        if (no) ser.write(opt, no);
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
        uint8_t hb[16];
        size_t nh = msp::dpHeartbeat(hb, sizeof hb);
        size_t n = msp::dpDraw(s_out, sizeof s_out);
        if (!room(n + nh)) return;
        ser.write(hb, nh);                 // "grab", then draw
        ser.write(s_out, n);
        s_needDraw = false;
    }
}

namespace osd {

void begin() {
    const Settings& cfg = settings::boot();
    if (const BoardUart* u = boardUart(cfg.osdUart)) {
        auto* hs = new UartPort(u->rx, u->tx);
        hs->begin(OSD_BAUD);
        s_port = hs;
    }
    canvas.setSize(cfg.osdCols, cfg.osdRows);
    memset(s_rowHash, 0, sizeof s_rowHash);
    OsdSaved s;
    if (store::load(OSD_KIND, &s, sizeof s) == sizeof s && s.version == 1) s_set = s;
    // The chip is set up either way: in digital mode its overlay is just off,
    // so camera video passes through clean.
    if (osd_analog::begin(s_set.system)) osd_analog::setEnabled(s_set.mode == 1);
    osd_screens::begin();
}

bool analogMode() { return s_set.mode == 1; }
uint8_t analogSystem() { return s_set.system; }
bool metric() { return s_set.metric; }
bool analogPresent() { return osd_analog::present(); }

// {"mode":"analog","analogSystem":"PAL","units":"metric",...}: other keys ignored
bool applyJson(const char* js) {
    char v[16];
    if (jsonStr(js, "mode", v, sizeof v)) s_set.mode = !strcmp(v, "analog");
    if (jsonStr(js, "analogSystem", v, sizeof v)) s_set.system = !strcmp(v, "PAL") ? 1 : !strcmp(v, "NTSC") ? 2 : 0;
    if (jsonStr(js, "units", v, sizeof v)) s_set.metric = strcmp(v, "imperial") != 0;
    if (osd_analog::present()) {
        osd_analog::begin(s_set.system);
        osd_analog::setEnabled(s_set.mode == 1);
    }
    char err[80] = "";
    osd_screens::applyJson(js, err, sizeof err);
    s_needClear = true;
    return true;
}

bool save() { return store::save(OSD_KIND, &s_set, sizeof s_set) && osd_screens::save(); }

bool writeFontChar(uint8_t code, const uint8_t* d) { return osd_analog::writeChar(code, d); }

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
            if (s_sendOptions) {
                n = msp::dpOptions(0, dpResolution(), s_out, sizeof s_out);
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
            s_needClear = true;            // options + clear + every row + draw: resyncs an air unit that booted late
        }
    }
    pump();

    // Analog overlay: same screen, 30 columns, at the OSD refresh rate.
    if (s_set.mode == 1 && osd_analog::present() && now - s_lastAnalogMs >= 1000 / OSD_REFRESH_HZ) {
        s_lastAnalogMs = now;
        OsdData d{};
        fillOsdData(d);
        acanvas.setSize(osd_analog::COLS, osd_analog::rows());
        if (!osd_screens::render(acanvas, true)) osdRender(d, acanvas);
        osd_analog::update(acanvas);
    }
}

bool linked() { return s_lastReqMs && millis() - s_lastReqMs < 2000; }

void command(const char* arg, Print& out) {
    if (!strncmp(arg, "options ", 8)) {
        s_sendOptions = !strcmp(arg + 8, "on");
        s_needClear = true;
    } else if (!strncmp(arg, "res ", 4)) {
        s_resOverride = constrain(atoi(arg + 4), -1, 3);
        s_needClear = true;
    } else if (*arg) {
        out.print("usage: osd | osd options on|off | osd res 0..3 (-1 = auto)\r\n");
        return;
    }
    report(out);
}

void report(Print& out) {
    uint32_t now = millis();
    out.printf("mode %s (saved; change it in the configurator OSD tab), units %s\r\n", s_set.mode ? "ANALOG" : "DIGITAL",
               s_set.metric ? "metric" : "imperial");
    osd_analog::report(out);
    const BoardUart* u = boardUart(settings::boot().osdUart);
    out.printf("OSD on %s at %lu baud, mode %s, canvas %dx%d\r\n", u ? u->pads : "no UART", (unsigned long)OSD_BAUD,
               settings::boot().osdDjiHd ? "HD canvas (O3/O4/WTFOS)" : "stock Vista legacy", canvas.cols(), canvas.rows());
    out.printf("DP options %s, resolution code %u (until reboot: osd options on|off, osd res N)\r\n",
               s_sendOptions ? "on" : "off", dpResolution());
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
