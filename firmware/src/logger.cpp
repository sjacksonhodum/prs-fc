#include "logger.h"
#include "config.h"
#include "flashlog.h"
#include "logrec.h"
#include "state.h"
#include "bytes.h"
#include "pdb.h"
#include "io_core.h"
#include "osd.h"
#include "settings.h"

// Sized for the longest pre-launch history at the IMU rate; the settings can ask for less.
static constexpr uint32_t PRE_N = (LOG_PRETRIGGER_MS * IMU_RATE_HZ) / 1000 + 1;
static uint8_t s_pre[PRE_N][64];
static uint32_t s_preHead = 0, s_preCount = 0;
static uint8_t s_seq = 0;
static uint32_t s_lastSampleUs = 0, s_lastSlowMs = 0, s_lastImu = 0;
static bool s_highRate = false;
static uint32_t s_lastSysMs = 0;
static uint8_t s_lastRails = 0xFF, s_lastIo = 0xFF;

static int16_t cdeg(float c) { return isnan(c) ? INT16_MIN : sat_i16(c * 100); }

// Rails / recording / CPU / temperatures: 10 Hz in flight, 2 Hz on the pad,
// and straight away when a rail or the recording state changes.
static void logSystem(uint32_t now, bool flight) {
    uint8_t rails = pdb::mask();
    uint8_t io = (io::recording() ? 1 : 0) | (osd::linked() ? 2 : 0) | (R.armed ? 4 : 0);
    bool changed = rails != s_lastRails || io != s_lastIo;
    if (!changed && now - s_lastSysMs < (flight ? 100u : 500u)) return;
    s_lastSysMs = now;
    s_lastRails = rails;
    s_lastIo = io;
    logrec::System s{};
    s.t_ms = now;
    s.rails = rails;
    s.io = io;
    s.cpu_pct = R.cpuPct;
    s.mcu_temp_cdeg = cdeg(R.mcuTempC);
    s.imu_temp_cdeg = cdeg(R.imuTempC);
    s.imu_hz = sat_u16(R.imuHz);
    s.loop_hz = R.loopHz;
    s.errors = R.errorCount;
    s.snr_db = R.link.snr;
    s.flash_pct = flashlog::usedPercent();
    uint8_t rec[64];
    logrec::encodeSystem(s, s_seq++, rec);
    flashlog::append(rec);
}

static void buildSample(uint8_t* rec) {
    const FlightComputer& fc = R.fc;
    logrec::Sample s{};
    s.t_ms = millis();
    s.state = (uint8_t)fc.state();
    s.flags = R.flags();
    s.alt_cm = sat_i32(fc.altM() * 100);
    s.vel_dms = sat_i16(fc.velMs() * 10);
    s.pressure_pa = (uint32_t)fc.pressurePa();
    s.baro_temp_cdeg = sat_i16(fc.baroTempC() * 100);
    for (int i = 0; i < 3; i++) {
        s.acc_mg[i] = sat_i16(fc.lastAcc[i] / 9.80665f * 1000);
        s.gyro_ddps[i] = sat_i16(fc.lastGyro[i] * 572.958f);
    }
    for (int i = 0; i < 4; i++) s.quat[i] = sat_i16(fc.ahrs().q[i] * 10000);
    s.lat_e7 = R.gps.latE7;
    s.lon_e7 = R.gps.lonE7;
    s.gps_alt_m = sat_i16(R.gps.altMslCm / 100.0f);
    s.sats = R.gps.sats;
    s.vbat_mv = sat_u16(R.power.vbat * 1000);
    s.current_ca = sat_i16(R.power.current * 100);
    s.tilt_cdeg = sat_u16(fc.tiltDeg() * 100);
    s.fix_type = R.gps.fix ? R.gps.fixType : 0;
    s.rssi_dbm = R.link.rssiDbm;
    s.lq = R.link.lq;
    logrec::encodeSample(s, s_seq++, rec);
}

namespace logger {

void begin() { s_lastSampleUs = micros(); }

bool active() { return flashlog::ok() && !flashlog::full() && !flashlog::erasing(); }

void session(const char* note) {
    logrec::Session s{};
    s.t_ms = millis();
    s.fw_version = logrec::FW_VERSION;
    s.reset_reason = R.resetReason;
    s.boot_count = R.bootCount;
    s.imu_type = R.imuType;
    s.baro_ok = R.baroOk;
    s.ground_pa = (uint32_t)R.fc.groundPa();
    s.record_index = flashlog::usedRecords();
    strncpy(s.note, note, sizeof(s.note) - 1);
    uint8_t rec[64];
    logrec::encodeSession(s, s_seq++, rec);
    flashlog::append(rec);
    flashlog::flush();
}

void event(uint8_t code, uint8_t sev, int32_t value, const char* text) {
    logrec::Event e{};
    e.t_ms = millis();
    e.code = code;
    e.severity = sev;
    e.state = (uint8_t)R.fc.state();
    e.value = value;
    strncpy(e.text, text, sizeof(e.text) - 1);
    uint8_t rec[64];
    logrec::encodeEvent(e, s_seq++, rec);
    flashlog::append(rec);
    flashlog::flush();
}

void poll() {
    if (!active()) return;
    // One record per new IMU sample (so no duplicates and none skipped), at
    // most LOG_RATE_FLIGHT_HZ.
    uint32_t nowUs = micros();
    if (R.imuSamples == s_lastImu && nowUs - s_lastSampleUs < 100000) return;   // (no IMU: still 10 Hz)
    if (nowUs - s_lastSampleUs < 1000000UL / settings::get().logRateFlightHz - 50) return;
    s_lastImu = R.imuSamples;
    s_lastSampleUs = nowUs;
    uint32_t now = millis();

    bool want = R.fc.inFlight() || R.forceLog;
    uint8_t rec[64];
    buildSample(rec);

    if (want) {
        if (!s_highRate) {
            // Launch just happened: write the pre-trigger history first.
            uint32_t start = (s_preHead + PRE_N - s_preCount) % PRE_N;
            for (uint32_t i = 0; i < s_preCount; i++) flashlog::append(s_pre[(start + i) % PRE_N]);
            s_preCount = 0;
            s_highRate = true;
        }
        flashlog::append(rec);
        logSystem(now, true);
    } else {
        if (s_highRate) { s_highRate = false; flashlog::flush(); }
        memcpy(s_pre[s_preHead], rec, 64);
        s_preHead = (s_preHead + 1) % PRE_N;
        uint32_t keep = min(PRE_N, (uint32_t)settings::get().logPreMs * settings::get().logRateFlightHz / 1000 + 1);
        if (s_preCount < keep) s_preCount++;
        if (now - s_lastSlowMs >= 1000u / settings::get().logRatePadHz) {
            s_lastSlowMs = now;
            flashlog::append(rec);
        }
        logSystem(now, false);
    }
}

}  // namespace logger
