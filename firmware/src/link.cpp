#include "link.h"
#include "uart_port.h"
#include "prs_board.h"
#include "config.h"
#include "crsf.h"
#include "state.h"
#include "bytes.h"
#include "flashlog.h"
#include "io_core.h"
#include "pdb.h"
#include "settings.h"
#include "boardcfg.h"
#include "mav_link.h"
#include "mavlink.h"
#include <math.h>

using namespace proto;

static HardwareSerial* s_ser = nullptr;
static uint8_t s_mode = LINK_MODE_LORA;
static crsf::Parser parser;
static link::CommandHandler s_handler = nullptr;
static uint32_t s_lastByteUs = 0;
static uint32_t s_lastBudgetMs = 0;
static float s_budget = 0;
static uint8_t s_slot = 0;
static uint8_t s_fastSeq = 0, s_statusSeq = 0;
static uint32_t s_rawRx = 0;
static float s_bytesPerSec = LORA_START_BYTES_PER_SEC;
static uint32_t s_baud = 0;

// LoRa event repeat queue (MAVLink sends each event once as STATUSTEXT)
struct PendingEvent { EventMsg e; uint8_t repeats; uint32_t nextMs; };
static constexpr int EVQ = 8;
static PendingEvent s_ev[EVQ];

// LoRa schedule: our own ground station reads everything from the fast and
// status frames, so no other frame types.
enum Slot : uint8_t { S_FAST, S_STATUS };
static const Slot LORA_FLIGHT_SCHED[] = {S_FAST, S_FAST, S_FAST, S_STATUS};
static const Slot LORA_GROUND_SCHED[] = {S_FAST, S_STATUS};
static size_t buildFrame(Slot s, crsf::FrameBuilder& b);

// Per-frame-type downlink statistics for the configurator (DOWNLINK).
constexpr int KINDS = 20;
struct FrameStat {
    const char* name = nullptr;
    uint32_t count = 0;
    uint32_t times[8] = {0};
    uint8_t ti = 0, len = 0;
    uint8_t last[64];
};
static FrameStat s_stat[KINDS];

static bool s_pt = false;
static uint32_t s_ptMs = 0;

static void noteSent(const char* kind, const uint8_t* f, size_t n) {
    FrameStat* st = nullptr;
    for (auto& s : s_stat) {
        if (s.name == kind || (s.name && !strcmp(s.name, kind))) { st = &s; break; }
        if (!s.name) { s.name = kind; st = &s; break; }
    }
    if (!st) return;
    st->count++;
    st->times[st->ti++ % 8] = millis();
    st->len = (uint8_t)min(n, sizeof st->last);
    memcpy(st->last, f, st->len);
}

static bool runFromMavlink(const CommandMsg& c) { return s_handler ? s_handler(c) : false; }

namespace link {

void begin() {
    const Settings& cfg = settings::boot();
    s_mode = cfg.linkMode;
    const BoardUart* u = boardUart(cfg.linkUart);
    for (int i = 0; !u && i < boardcfg::uartCount(); i++)     // not set: the first UART that isn't the GPS
      if (boardcfg::uartAt(i)->id != boardcfg::get().gpsUart) u = boardcfg::uartAt(i);
    if (!u) return;                                  // no UARTs known yet (generic board, not set up)
    s_ser = new UartPort(u->rx, u->tx);
    s_baud = s_mode == LINK_MODE_MAVLINK ? MAVLINK_BAUD : LORA_BAUD;
    s_bytesPerSec = s_mode == LINK_MODE_MAVLINK ? cfg.telemetryBps : LORA_START_BYTES_PER_SEC;
    s_ser->begin(s_baud);
    s_lastBudgetMs = millis();
    mavlink_link::begin(runFromMavlink);
}

uint8_t mode() { return s_mode; }
const char* modeName() { return s_mode == LINK_MODE_MAVLINK ? "mavlink" : "lora"; }
const char* pads() {
    const BoardUart* u = boardUart(settings::boot().linkUart);
    return u ? u->pads : "?";
}

void onCommand(CommandHandler h) { s_handler = h; }

bool passthroughActive() { return s_pt; }

size_t passthrough(const uint8_t* in, size_t n, uint8_t* out, size_t cap) {
    HardwareSerial& ser = *s_ser;
    if (!s_pt) {
        // entering: throw away half-read telemetry traffic from the radio
        while (ser.available()) ser.read();
        parser.reset();
        ser.write('\n');        // end the half-sent telemetry so the radio sees a fresh line
        s_pt = true;
    }
    s_ptMs = millis();
    if (n) ser.write(in, n);
    size_t k = 0;
    while (k < cap && ser.available()) out[k++] = (uint8_t)ser.read();
    return k;
}
static bool s_bridge = false;
static uint32_t s_bridgeUsbMs = 0;
static uint8_t s_bridgeEsc = 0;

static void bridgeEnd() {
    s_bridge = false;
    while (s_ser->available()) s_ser->read();
    parser.reset();
}

void bridgeBegin() {
    while (s_ser->available()) s_ser->read();
    parser.reset();
    s_ser->write('\n');            // end any half-sent telemetry frame for the radio
    s_bridge = true;
    s_bridgeUsbMs = millis();
    s_bridgeEsc = 0;
}

bool bridging() { return s_bridge; }

void bridgePoll() {
    if (!s_bridge) return;
    HardwareSerial& ser = *s_ser;
    if (R.fc.inFlight() || millis() - s_bridgeUsbMs > 30000) { bridgeEnd(); return; }
    // USB -> radio, only as much as the UART can take right now (never blocks)
    int room = ser.availableForWrite();
    const size_t escLen = strlen(BRIDGE_END);
    while (room > 0 && Serial.available()) {
        uint8_t b = (uint8_t)Serial.read();
        s_bridgeUsbMs = millis();
        if (b == (uint8_t)BRIDGE_END[s_bridgeEsc]) {
            if (++s_bridgeEsc == escLen) { bridgeEnd(); return; }
        } else {
            s_bridgeEsc = b == (uint8_t)BRIDGE_END[0] ? 1 : 0;
        }
        ser.write(b);
        room--;
    }
    // radio -> USB
    uint8_t buf[128];
    int out = Serial.availableForWrite();
    size_t k = 0;
    while (k < sizeof buf && (int)k < out && ser.available()) buf[k++] = (uint8_t)ser.read();
    if (k) Serial.write(buf, k);
}

void setBaud(uint32_t baud) { s_ser->end(); s_ser->begin(baud); s_baud = baud; parser.reset(); }
uint32_t baud() { return s_baud; }
uint32_t rawRxBytes() { return s_rawRx; }
void setRate(uint32_t bps) { s_bytesPerSec = bps; }
uint32_t rate() { return (uint32_t)s_bytesPerSec; }
uint32_t goodFrames() { return parser.goodFrames; }

int frameKinds() { return KINDS; }
bool frameStat(int i, FrameInfo& out) {
    if (i < 0 || i >= KINDS || !s_stat[i].count) return false;
    const FrameStat& st = s_stat[i];
    uint32_t now = millis();
    uint8_t n = st.count < 8 ? (uint8_t)st.count : 8;
    uint32_t newest = st.times[(st.ti + 7) % 8], oldest = st.times[(st.ti + 8 - n) % 8];
    out.name = st.name;
    out.count = st.count;
    out.ageMs = now - newest;
    // rate over the last (up to) 8 sends; 0 once it has gone quiet
    out.rateHz = (n >= 2 && newest != oldest && out.ageMs < 3000) ? (n - 1) * 1000.0f / (newest - oldest) : 0;
    out.bytes = st.last;
    out.len = st.len;
    return true;
}

void queueEvent(const EventMsg& e) {
    if (s_mode == LINK_MODE_MAVLINK) { mavlink_link::queueEvent(e); return; }
    int idx = -1;
    for (int i = 0; i < EVQ; i++) if (s_ev[i].repeats == 0) { idx = i; break; }
    if (idx < 0) {   // queue full: replace the one with fewest repeats left
        idx = 0;
        for (int i = 1; i < EVQ; i++) if (s_ev[i].repeats < s_ev[idx].repeats) idx = i;
    }
    s_ev[idx].e = e;
    s_ev[idx].repeats = 3;
    s_ev[idx].nextMs = 0;
}

static void handleLoraFrame() {
    uint32_t now = millis();
    const uint8_t* p = parser.payload();
    size_t n = parser.payloadLen();
    if (parser.type() == crsf::T_CUSTOM) {
        // The rocket LoRa radio's report: how fast we may send, and how well
        // it hears the ground station. "Link up" means the ground is heard,
        // not just that the radio module is alive.
        RadioStatus rs;
        if (decodeRadio(p, n, rs)) {
            R.link.lastRadioMs = now;
            if (rs.budget_bps >= 20) s_bytesPerSec = rs.budget_bps > 8000 ? 8000 : rs.budget_bps;
            if (rs.up_lq) {
                R.link.lastFrameMs = now;
                R.link.lq = rs.up_lq;
                R.link.rssiDbm = rs.gnd_rssi_dbm;
                R.link.snr = rs.gnd_snr_db;
                R.link.lastStatsMs = now;
            } else {
                R.link.lq = 0;
            }
        }
        return;
    }
    if (parser.type() == crsf::T_MSP_WRITE || parser.type() == crsf::T_MSP_REQ) {
        R.link.lastFrameMs = now;
        CommandMsg c;
        if (parseCommandFrame(parser.type(), p, n, c)) {
            R.link.lastCmdMs = now;
            if (s_handler) s_handler(c);
        }
    }
}

static void pollLora(uint32_t now) {
    HardwareSerial& ser = *s_ser;
    crsf::FrameBuilder b;
    size_t n = 0;

    // Events first: rare and important. If one is due, it goes next.
    for (int i = 0; i < EVQ; i++) {
        if (!s_ev[i].repeats || now < s_ev[i].nextMs) continue;
        uint8_t pl[crsf::MAX_PAYLOAD];
        size_t pn = encodeEvent(s_ev[i].e, pl, sizeof pl);
        b.begin(crsf::T_CUSTOM);
        b.bytes(pl, pn);
        n = b.finish();
        if (n == 0) { s_ev[i].repeats = 0; continue; }
        if (s_budget < n || ser.availableForWrite() < (int)n) return;   // wait for room
        s_ev[i].repeats--;
        s_ev[i].nextMs = now + 400;
        break;
    }

    const char* kind = "event";
    if (n == 0) {
        bool flight = R.fc.inFlight();
        const Slot* sched = flight ? LORA_FLIGHT_SCHED : LORA_GROUND_SCHED;
        size_t len = flight ? sizeof(LORA_FLIGHT_SCHED) : sizeof(LORA_GROUND_SCHED);
        Slot s = sched[s_slot % len];
        n = buildFrame(s, b);
        if (n == 0) { s_slot++; return; }
        if (s_budget < n || ser.availableForWrite() < (int)n) return;  // try again later
        s_slot++;
        kind = s == S_FAST ? "fast" : "status";
        // Sequence numbers count frames actually transmitted, so the ground
        // station's loss figure measures the radio link, not our scheduler.
        if (s == S_FAST) s_fastSeq++;
        else s_statusSeq++;
    }
    ser.write(b.data(), n);
    noteSent(kind, b.data(), n);
    s_budget -= n;
    R.link.txBytes += n;
    R.link.txFrames++;
}

static void pollMavlink(uint32_t now) {
    uint8_t out[mav::MAX_FRAME];
    const char* kind = "";
    // A few frames per loop at most; the budget limits the rest.
    for (int i = 0; i < 4; i++) {
        int room = s_ser->availableForWrite();
        size_t n = mavlink_link::next(out, sizeof out, min(s_budget, (float)room), now, kind);
        if (!n) return;
        s_ser->write(out, n);
        noteSent(kind, out, n);
        s_budget -= n;
        R.link.txBytes += n;
        R.link.txFrames++;
    }
}

void poll() {
    if (s_bridge) return;                          // the USB bridge owns the UART
    HardwareSerial& ser = *s_ser;
    if (s_pt) {
        if (millis() - s_ptMs < 4000) return;      // radio bytes wait for the configurator
        s_pt = false;
        while (ser.available()) ser.read();
        parser.reset();
    }
    uint32_t nowUs = micros();
    uint32_t now = millis();
    int budget = 512;
    while (ser.available() && budget--) {
        uint8_t b = ser.read();
        s_rawRx++;
        if (s_mode == LINK_MODE_MAVLINK) { mavlink_link::rx(b, now); continue; }
        // >3 ms of silence inside a frame means we lost bytes: resync.
        if (nowUs - s_lastByteUs > 3000) parser.reset();
        s_lastByteUs = nowUs;
        if (parser.feed(b)) handleLoraFrame();
    }
    R.link.crcErrors = s_mode == LINK_MODE_MAVLINK ? mavlink_link::errors() : parser.crcErrors;

    // Telemetry budget
    float bps = s_bytesPerSec * (s_mode == LINK_MODE_MAVLINK ? mavlink_link::budgetScale() : 1.0f);
    s_budget += (now - s_lastBudgetMs) * (bps / 1000.0f);
    s_lastBudgetMs = now;
    float cap = s_mode == LINK_MODE_MAVLINK ? 300.0f : 128.0f;
    if (s_budget > cap) s_budget = cap;

    if (s_mode == LINK_MODE_MAVLINK) pollMavlink(now);
    else pollLora(now);
}

}  // namespace link

// LoRa frames
static size_t buildFrame(Slot s, crsf::FrameBuilder& b) {
    const FlightComputer& fc = R.fc;
    const GpsState& g = R.gps;
    uint32_t now = millis();
    uint8_t pl[crsf::MAX_PAYLOAD];
    size_t pn;
    if (s == S_FAST) {
        FastTelemetry t{};
        t.seq = s_fastSeq;          // incremented only once actually sent
        t.t_ms = now;
        t.state = (uint8_t)fc.state();
        t.flags = R.flags();
        t.alt_cm = sat_i32(fc.altM() * 100);
        t.vel_dms = sat_i16(fc.velMs() * 10);
        for (int i = 0; i < 3; i++) {
            t.acc_mg[i] = sat_i16(fc.lastAcc[i] / 9.80665f * 1000);
            t.gyro_ddps[i] = sat_i16(fc.lastGyro[i] * 57.29578f * 10);
        }
        t.pressure_pa = (uint32_t)fc.pressurePa();
        t.tilt_cdeg = sat_u16(fc.tiltDeg() * 100);
        t.vbat_mv = sat_u16(R.power.vbat * 1000);
        t.vacc_mg = sat_i16(fc.vertAccMs2() / 9.80665f * 1000);
        for (int i = 0; i < 4; i++) t.quat[i] = sat_i16(fc.ahrs().q[i] * 10000);
        pn = encodeFast(t, pl, sizeof pl);
    } else {
        StatusTelemetry t{};
        t.seq = s_statusSeq;
        t.t_ms = now;
        t.lat_e7 = g.latE7;
        t.lon_e7 = g.lonE7;
        t.gps_alt_dm = g.altMslCm / 10;
        t.gspeed_cms = g.speedCms;
        t.heading_cdeg = g.headingCdeg;
        t.sats = g.sats;
        t.fix_type = g.fix ? g.fixType : 0;
        t.hdop_x10 = sat_u8(g.hdopX10);
        t.max_alt_cm = sat_i32(fc.maxAltM() * 100);
        t.max_vel_dms = sat_i16(fc.maxVelMs() * 10);
        t.max_acc_mg = sat_u16(fc.maxAccG() * 1000);
        t.baro_temp_cdeg = sat_i16(fc.baroTempC() * 100);
        t.current_ca = sat_i16(R.power.current * 100);
        t.used_mah = sat_u16(R.power.mah);
        t.flash_pct = flashlog::usedPercent();
        t.rssi_dbm = R.link.rssiDbm;
        t.lq = R.link.lq;
        t.reset_reason = R.resetReason;
        t.error_count = R.errorCount;
        t.pad_dist_m = sat_u16(R.padDistM);
        t.pad_bearing_deg = sat_u16(R.padBearingDeg);
        t.gps_unix = g.unixTime;
        t.apogee_time_ds = sat_u16(fc.apogeeTimeMs() / 100.0f);
        t.flight_time_ds = sat_u16(fc.flightTimeMs(now) / 100.0f);
        t.io = (io::recording() ? 1 : 0) | (uint8_t)(pdb::mask() << 1);
        pn = encodeStatus(t, pl, sizeof pl);
    }
    b.begin(crsf::T_CUSTOM);
    b.bytes(pl, pn);
    return b.finish();
}
