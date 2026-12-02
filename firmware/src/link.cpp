#include "link.h"
#include "board.h"
#include "config.h"
#include "crsf.h"
#include "state.h"
#include "bytes.h"
#include "flashlog.h"
#include "io_core.h"
#include "pdb.h"
#include <math.h>

using namespace proto;

static HardwareSerial ser(CRSF_RX_PIN, CRSF_TX_PIN);
static crsf::Parser parser;
static link::CommandHandler s_handler = nullptr;
static uint32_t s_lastByteUs = 0;
static uint32_t s_lastBudgetMs = 0;
static float s_budget = 0;
static uint8_t s_slot = 0;
static uint8_t s_fastSeq = 0, s_statusSeq = 0;
static uint32_t s_rawRx = 0;
static float s_bytesPerSec = LINK_MODE == LINK_MODE_LORA ? LORA_START_BYTES_PER_SEC : TELEMETRY_BYTES_PER_SEC;
static uint32_t s_baud = 0;

// Event repeat queue
struct PendingEvent { EventMsg e; uint8_t repeats; uint32_t nextMs; };
static constexpr int EVQ = 8;
static PendingEvent s_ev[EVQ];

enum Slot : uint8_t { S_FAST, S_STATUS, S_GPS, S_ATT, S_BATT, S_MODE, S_VARIO, S_BARO };
// The ELRS link only carries ~150 B/s, so the schedule spends it carefully.
// In flight: mostly fast frames (altitude, speed, IMU), plus GPS for recovery
// and the flight-mode / baro-altitude sensors for the radio's own display.
// Battery, attitude and vario are inside the fast/status frames already.
static const Slot FLIGHT_SCHED[] = {S_FAST, S_FAST, S_GPS, S_FAST, S_FAST, S_STATUS,
                                    S_FAST, S_FAST, S_MODE, S_FAST, S_FAST, S_BARO};
// On the ground: GPS + status matter more (recovery, pad checks).
static const Slot GROUND_SCHED[] = {S_STATUS, S_GPS, S_FAST, S_MODE, S_BATT, S_STATUS, S_GPS, S_FAST, S_BARO};
// LoRa carries kB/s and only goes to our own ground station, which reads
// everything from the fast + status frames: no standard CRSF sensor frames.
static const Slot LORA_FLIGHT_SCHED[] = {S_FAST, S_FAST, S_FAST, S_STATUS};
static const Slot LORA_GROUND_SCHED[] = {S_FAST, S_STATUS};

static size_t buildFrame(Slot s, crsf::FrameBuilder& b);

// Per-frame-type downlink statistics for the configurator (DOWNLINK).
// Index = Slot, plus one for event frames.
constexpr int K_EVENT = 8, KINDS = 9;
static const char* const KIND_NAME[KINDS] = {"fast", "status", "gps", "attitude", "battery", "flightmode", "vario", "baro", "event"};
struct FrameStat {
    uint32_t count = 0;
    uint32_t times[8] = {0};
    uint8_t ti = 0, len = 0;
    uint8_t last[crsf::MAX_FRAME];
};
static FrameStat s_stat[KINDS];

static bool s_pt = false;
static uint32_t s_ptMs = 0;

static void noteSent(int kind, const uint8_t* f, size_t n) {
    FrameStat& st = s_stat[kind];
    st.count++;
    st.times[st.ti++ % 8] = millis();
    st.len = (uint8_t)min(n, sizeof st.last);
    memcpy(st.last, f, st.len);
}

namespace link {

void begin() {
    s_baud = LINK_MODE == LINK_MODE_LORA ? LORA_BAUD : LINK_MODE == LINK_MODE_AIRPORT ? AIRPORT_BAUD : CRSF_BAUD;
    ser.begin(s_baud);
    s_lastBudgetMs = millis();
}

void onCommand(CommandHandler h) { s_handler = h; }

bool passthroughActive() { return s_pt; }

size_t passthrough(const uint8_t* in, size_t n, uint8_t* out, size_t cap) {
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
    while (ser.available()) ser.read();
    parser.reset();
}

void bridgeBegin() {
    while (ser.available()) ser.read();
    parser.reset();
    ser.write('\n');            // end any half-sent telemetry frame for the radio
    s_bridge = true;
    s_bridgeUsbMs = millis();
    s_bridgeEsc = 0;
}

bool bridging() { return s_bridge; }

void bridgePoll() {
    if (!s_bridge) return;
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

void setBaud(uint32_t baud) { ser.end(); ser.begin(baud); s_baud = baud; parser.reset(); }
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
    out.name = KIND_NAME[i];
    out.count = st.count;
    out.ageMs = now - newest;
    // rate over the last (up to) 8 sends; 0 once it has gone quiet
    out.rateHz = (n >= 2 && newest != oldest && out.ageMs < 3000) ? (n - 1) * 1000.0f / (newest - oldest) : 0;
    out.bytes = st.last;
    out.len = st.len;
    return true;
}

void queueEvent(const EventMsg& e) {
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

static void handleFrame() {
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
    R.link.lastFrameMs = now;
    switch (parser.type()) {
    case crsf::T_LINK_STATS: {
        crsf::LinkStats ls;
        if (crsf::decodeLinkStats(p, n, ls)) {
            R.link.lq = ls.upLq;
            uint8_t rssi = ls.antenna ? ls.upRssi2 : ls.upRssi1;
            R.link.rssiDbm = (int8_t)(-(int)rssi);
            R.link.snr = ls.upSnr;
            R.link.downLq = ls.downLq;
            R.link.downRssiDbm = (int8_t)(-(int)ls.downRssi);
            R.link.downSnr = ls.downSnr;
            R.link.rfMode = ls.rfMode;
            R.link.txPower = ls.upTxPower;
            R.link.lastStatsMs = now;
        }
        break;
    }
    case crsf::T_RC_CHANNELS:
        if (crsf::decodeRcChannels(p, n, R.link.rc)) R.link.lastRcMs = now;
        break;
    case crsf::T_MSP_WRITE:
    case crsf::T_MSP_REQ: {
        CommandMsg c;
        if (parseCommandFrame(parser.type(), p, n, c)) {
            R.link.lastCmdMs = now;
            if (s_handler) s_handler(c);
        }
        break;
    }
    default: break;
    }
}

void poll() {
    if (s_bridge) return;                          // the USB bridge owns the UART
    if (s_pt) {
        if (millis() - s_ptMs < 4000) return;      // radio bytes wait for the configurator
        s_pt = false;
        while (ser.available()) ser.read();
        parser.reset();
    }
    uint32_t nowUs = micros();
    int budget = 512;
    while (ser.available() && budget--) {
        uint8_t b = ser.read();
        s_rawRx++;
        // >3 ms of silence inside a frame means we lost bytes: resync.
        if (nowUs - s_lastByteUs > 3000) parser.reset();
        s_lastByteUs = nowUs;
        if (parser.feed(b)) handleFrame();
    }
    R.link.crcErrors = parser.crcErrors;

    // ---- telemetry budget
    uint32_t now = millis();
    s_budget += (now - s_lastBudgetMs) * (s_bytesPerSec / 1000.0f);
    s_lastBudgetMs = now;
    if (s_budget > 128) s_budget = 128;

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

    int kind = K_EVENT;
    if (n == 0) {
        bool flight = R.fc.inFlight();
        const Slot* sched;
        size_t len;
        if (LINK_MODE == LINK_MODE_LORA) {
            sched = flight ? LORA_FLIGHT_SCHED : LORA_GROUND_SCHED;
            len = flight ? sizeof(LORA_FLIGHT_SCHED) : sizeof(LORA_GROUND_SCHED);
        } else {
            sched = flight ? FLIGHT_SCHED : GROUND_SCHED;
            len = flight ? sizeof(FLIGHT_SCHED) : sizeof(GROUND_SCHED);
        }
        Slot s = sched[s_slot % len];
        n = buildFrame(s, b);
        if (n == 0) { s_slot++; return; }
        if (s_budget < n || ser.availableForWrite() < (int)n) return;  // try again later
        s_slot++;
        kind = s;
        // Sequence numbers count frames actually transmitted, so the ground
        // station's loss figure measures the radio link, not our scheduler.
        if (s == S_FAST) s_fastSeq++;
        else if (s == S_STATUS) s_statusSeq++;
    }
    ser.write(b.data(), n);
    noteSent(kind, b.data(), n);
    s_budget -= n;
    R.link.txBytes += n;
    R.link.txFrames++;
}

}  // namespace link

// ----------------------------------------------------------------- frames
static size_t buildFrame(Slot s, crsf::FrameBuilder& b) {
    const FlightComputer& fc = R.fc;
    const GpsState& g = R.gps;
    uint32_t now = millis();
    switch (s) {
    case S_FAST: {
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
        uint8_t pl[crsf::MAX_PAYLOAD];
        size_t pn = encodeFast(t, pl, sizeof pl);
        b.begin(crsf::T_CUSTOM);
        b.bytes(pl, pn);
        return b.finish();
    }
    case S_STATUS: {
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
        t.gps_unix = g.unix;
        t.apogee_time_ds = sat_u16(fc.apogeeTimeMs() / 100.0f);
        t.flight_time_ds = sat_u16(fc.flightTimeMs(now) / 100.0f);
        t.io = (io::recording() ? 1 : 0) | (uint8_t)(pdb::mask() << 1);
        uint8_t pl[crsf::MAX_PAYLOAD];
        size_t pn = encodeStatus(t, pl, sizeof pl);
        b.begin(crsf::T_CUSTOM);
        b.bytes(pl, pn);
        return b.finish();
    }
    case S_GPS: {
        // Standard CRSF GPS: the handset shows these as GPS / Sats / GSpd /
        // Hdg / Alt sensors, so you can read coordinates off the radio.
        if (g.latE7 == 0 && g.lonE7 == 0) return 0;
        b.begin(crsf::T_GPS);
        b.i32be(g.latE7);
        b.i32be(g.lonE7);
        b.u16be(sat_u16(g.speedCms * 0.36f));          // km/h * 10
        b.u16be(g.headingCdeg);
        b.u16be(sat_u16(g.altMslCm / 100.0f + 1000));  // m + 1000
        b.u8(g.fix ? g.sats : 0);
        return b.finish();
    }
    case S_ATT: {
        float r, p, y;
        fc.ahrs().euler(r, p, y);
        b.begin(crsf::T_ATTITUDE);
        b.i16be(sat_i16(p * 10000));
        b.i16be(sat_i16(r * 10000));
        b.i16be(sat_i16(y * 10000));
        return b.finish();
    }
    case S_BATT: {
        b.begin(crsf::T_BATTERY);
        b.u16be(sat_u16(R.power.vbat * 10));
        b.u16be(sat_u16(R.power.current * 10));
        b.u24be((uint32_t)R.power.mah);
        uint8_t pct = 0;
        if (R.power.cells) {
            float c = R.power.vbat / R.power.cells;
            pct = (uint8_t)constrain((c - 3.3f) / (4.2f - 3.3f) * 100, 0, 100);
        }
        b.u8(pct);
        return b.finish();
    }
    case S_MODE: {
        // Flight-mode string: shows on the handset's FM sensor.
        char m[16];
        snprintf(m, sizeof m, "%s%s", stateName(fc.state()), R.sim ? "*SIM" : "");
        b.begin(crsf::T_FLIGHT_MODE);
        b.cstr(m, 14);
        return b.finish();
    }
    case S_VARIO:
        b.begin(crsf::T_VARIO);
        b.i16be(sat_i16(fc.velMs() * 100));            // cm/s
        return b.finish();
    case S_BARO: {
        // CRSF baro altitude: MSB clear = decimetres + 10000 (-1000..2276 m),
        // MSB set = metres (for higher flights).
        float h = fc.altM();
        uint16_t v;
        if (h < 2276.0f && h > -1000.0f) v = (uint16_t)((h + 1000.0f) * 10.0f);
        else v = 0x8000 | (uint16_t)constrain(h, 0, 32767);
        b.begin(crsf::T_BARO_ALT);
        b.u16be(v);
        return b.finish();
    }
    }
    return 0;
}
