// PRS-FC flight computer firmware for the Foxeer H743.
//
// The main loop is cooperative: every module does a bounded amount of work per
// call. The watchdog resets the MCU if the loop stalls, and the flight state
// survives that reset in the RTC backup registers.
#include <Arduino.h>
#include <stdarg.h>
#include "prs_board.h"
#include "config.h"
#include "state.h"
#include "system.h"
#include "imu.h"
#include "baro.h"
#include "gps.h"
#include "power.h"
#include "beeper.h"
#include "settings.h"
#include "boardcfg.h"
#include "vtx.h"
#include "logindex.h"
#include "flashlog.h"
#include "logger.h"
#include "link.h"
#include "osd.h"
#include "console.h"
#include "geo.h"
#include "sim.h"
#include "io_core.h"
#include "msp_host.h"
#include "pdb.h"
#include "osd_screens.h"

using namespace proto;

Rocket R;

static uint32_t s_lastImuUs = 0;
static uint32_t s_imuFailStreak = 0;
static uint32_t s_lastImuRetryMs = 0, s_lastBaroRetryMs = 0;
static uint32_t s_lastSnapMs = 0;
static uint8_t s_evSeq = 0;
static bool s_wasFix = false, s_wasLow = false;
static bool s_rcArmPrev = false;

// SIM mode
static FlightSim s_sim;
static uint32_t s_simEndMs = 0;
static float s_simBaroAcc = 0;

// Flags
uint16_t Rocket::flags() const {
    uint32_t now = millis();
    uint16_t f = 0;
    if (imuOk) f |= F_IMU_OK;
    if (baroOk) f |= F_BARO_OK;
    if (gps.present) f |= F_GPS_PRESENT;
    if (gps.fix) f |= F_GPS_FIX;
    if (flashOk) f |= F_FLASH_OK;
    if (logger::active()) f |= F_LOGGING;
    if (flashlog::full()) f |= F_LOG_FULL;
    if (link.lastFrameMs && now - link.lastFrameMs < 1500) f |= F_LINK;
    if (armed) f |= F_ARMED;
    if (fc.accSaturated) f |= F_ACCEL_SAT;
    if (power.low) f |= F_LOW_BATT;
    if (warmRestart) f |= F_WARM_RESTART;
    if (padPosSet) f |= F_PAD_POS_SET;
    if (osdLink) f |= F_OSD_LINK;
    if (findMe) f |= F_FINDME;
    if (sim) f |= F_SIM;
    return f;
}

// Events
void postEvent(EventCode code, EventSeverity sev, int32_t value, const char* fmt, ...) {
    EventMsg e{};
    e.seq = s_evSeq++;
    e.t_ms = millis();
    e.severity = sev;
    e.code = code;
    e.value = value;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(e.text, sizeof(e.text), fmt, ap);
    va_end(ap);
    link::queueEvent(e);
    logger::event(code, sev, value, e.text);
    osd_screens::note(e.text);               // the OSD "message" element

    // Flight events also drive the Programmer (arm/disarm edges come from io::poll).
    switch (code) {
    case EV_LAUNCH: io::emit(Ev::Launch); break;
    case EV_BURNOUT: io::emit(Ev::Burnout); break;
    case EV_APOGEE: io::emit(Ev::Apogee); break;
    case EV_LANDED: io::emit(Ev::Landed); break;
    case EV_GPS_FIX: io::emit(Ev::GpsFix); break;
    case EV_GPS_LOST: io::emit(Ev::GpsLost); break;
    case EV_LOG_FULL: io::emit(Ev::LogFull); break;
    default: break;
    }

    // While the web configurator is connected, events go out as MSP EVENT
    // frames instead of text so they don't interleave with binary replies.
    if (link::bridging()) {}                    // USB is a radio bridge right now: keep quiet
    else if (msphost::active()) msphost::pushEvent(code, sev, e.text);
    else if (Serial) Serial.printf("[%8lu] %s%s\r\n", (unsigned long)e.t_ms, sev == SEV_CRIT ? "!! " : (sev == SEV_WARN ? "! " : ""), e.text);
}

static void drainFlightEvents() {
    FlightEvent ev;
    while (R.fc.popEvent(ev)) {
        postEvent(ev.code, ev.sev, ev.value, "%s", ev.text);
        switch (ev.code) {
        case EV_CALIBRATED:
            if (R.fc.state() == FlightState::PAD) {
                if (settings::get().autoArm && !settings::get().armChannel) R.armed = true;   // otherwise arming is deliberate
                beeper::chirp(2, 80, 100);
            }
            break;
        case EV_LANDED: R.findMe = true; flashlog::flush(); logindex::noteMaxAlt(R.fc.maxAltM()); break;
        case EV_APOGEE: flashlog::flush(); break;
        default: break;
        }
    }
}

// Commands
bool runCommand(const CommandMsg& c, const char* src) {
    FlightState st = R.fc.state();
    bool ground = (st == FlightState::PAD || st == FlightState::LANDED || st == FlightState::CALIBRATING);
    bool ok = true;
    const char* why = "";
    switch (c.cmd) {
    case CMD_PING: break;
    case CMD_ZERO_BARO: ok = R.fc.zeroBaro(); why = "NOT ON PAD"; break;
    case CMD_LOG_START: R.forceLog = true; break;
    case CMD_LOG_STOP: R.forceLog = false; break;
    case CMD_FINDME: R.findMe = c.arg != 0; break;
    case CMD_RECORD:
        // Nothing would record: no power-board channel follows recording and
        // the DJI air unit isn't talking to us (off, or its VTX channel is off).
        if (c.arg && !(PDB_ENABLED && pdb::recordChannels()) && !osd::linked()) { ok = false; why = "NO DVR/AIR UNIT"; break; }
        io::setRecording(c.arg != 0);
        break;
    case CMD_OUTPUT: {
        int ch = c.arg & 0xFF;
        if (!PDB_ENABLED || ch < 1 || ch > pdb::N) { ok = false; why = "NO SUCH OUTPUT"; break; }
        pdb::set(ch, (c.arg & 0x100) != 0);
        postEvent(EV_INFO, SEV_INFO, ch, "%s %s", pdb::channel(ch).shortName, pdb::get(ch) ? "ON" : "OFF");
        break;
    }
    case CMD_ARM:
        // Arm only on the pad; disarm anywhere on the ground (incl. after landing).
        if (c.arg != 0 && st != FlightState::PAD) { ok = false; why = "NOT ON PAD"; break; }
        if (c.arg == 0 && !ground) { ok = false; why = "IN FLIGHT"; break; }
        R.armed = c.arg != 0;
        if (R.armed) osd_screens::onArm();   // "Show on FC" preview ends at arm
        postEvent(R.armed ? EV_ARMED : EV_DISARMED, SEV_INFO, 0, R.armed ? "ARMED" : "DISARMED");
        break;
    case CMD_ERASE_LOG:
        if (c.key != DANGER_KEY) { ok = false; why = "BAD KEY"; break; }
        if (!ground) { ok = false; why = "IN FLIGHT"; break; }
        flashlog::startErase();
        logindex::clear();
        break;
    case CMD_REBOOT:
        if (c.key != DANGER_KEY) { ok = false; why = "BAD KEY"; break; }
        if (!ground) { ok = false; why = "IN FLIGHT"; break; }
        postEvent(EV_CMD_ACK, SEV_WARN, c.cmd, "REBOOTING (%s)", src);
        flashlog::waitIdle(1000);
        delay(200);
        sys::reboot();
        break;
    case CMD_SIM_START:
        if (c.key != DANGER_KEY) { ok = false; why = "BAD KEY"; break; }
        if (st != FlightState::PAD || R.sim) { ok = false; why = "NOT ON PAD"; break; }
        {
            SimConfig sc;
            sc.groundPa = R.fc.pressurePa() > 0 ? R.fc.pressurePa() : 101325.0f;
            sc.padDelay = 4.0f;
            s_sim.begin(sc);
            R.sim = true;
            s_simEndMs = 0;
            s_simBaroAcc = 0;
            R.fc.restartCalibration(millis());
        }
        break;
    default: ok = false; why = "UNKNOWN";
    }
    if (c.cmd == CMD_PING) return true;      // heartbeat: link flag is enough, no event spam
    if (ok) postEvent(EV_CMD_ACK, SEV_INFO, c.cmd, "CMD %u OK (%s)", c.cmd, src);
    else postEvent(EV_CMD_REJECT, SEV_WARN, c.cmd, "CMD %u REFUSED: %s", c.cmd, why);
    return ok;
}

static bool onLinkCommand(const CommandMsg& c) {
    // The ground station retries a command until it sees the ACK. Retries
    // carry the same sequence number: ACK again, but don't execute twice.
    static uint8_t lastSeq = 0xFF, lastCmd = 0;
    static uint32_t lastMs = 0;
    uint32_t now = millis();
    if (c.cmd != CMD_PING && c.seq == lastSeq && c.cmd == lastCmd && now - lastMs < 5000) {
        postEvent(EV_CMD_ACK, SEV_INFO, c.cmd, "CMD %u OK (DUP)", c.cmd);
        return true;
    }
    lastSeq = c.seq;
    lastCmd = c.cmd;
    lastMs = now;
    return runCommand(c, "RADIO");
}

// CPU load
// The loop never sleeps, so "busy" = time spent beyond an empty pass. Each
// second: load = sum(pass time - fastest pass) / elapsed. Idle passes add
// ~0; IMU reads, flash writes, OSD and GPS work add their real time.
static void serviceLoadStats(uint32_t t0, uint32_t dt) {
    static uint32_t winStart = 0, n = 0, minDt = 0xFFFFFFFF, idle = 0, imu0 = 0;
    static uint64_t sum = 0;
    sum += dt;
    n++;
    if (dt < minDt) minDt = dt;
    uint32_t span = micros() - winStart;
    if (span < 1000000) return;
    uint32_t base = idle ? min(idle, minDt) : minDt;
    uint64_t busy = sum > (uint64_t)n * base ? sum - (uint64_t)n * base : 0;
    R.cpuPct = (uint8_t)min<uint64_t>(100, (busy * 100 + span / 2) / span);
    R.loopHz = (uint32_t)((uint64_t)n * 1000000 / span);
    R.loopAvgUs = (uint32_t)(sum / n);
    R.imuHz = (uint32_t)((uint64_t)(R.imuSamples - imu0) * 1000000 / span);
    imu0 = R.imuSamples;
    idle = minDt;
    winStart = micros();
    sum = 0;
    n = 0;
    minDt = 0xFFFFFFFF;
    (void)t0;
}

// Recording
// Recording = the power-board channels marked "on while recording" (DVR,
// cameras) + the DJI air unit, which records while we report ARMED to it.
// Every start / stop and every problem goes out as an event, so the ground
// station (and the radio OLED) say whether it's recording and if not, why.
static bool s_recAir = false;          // air unit linked, as last reported
static uint32_t s_airChangeMs = 0;

static void onRecording(bool on) {
#if PDB_ENABLED
    pdb::onRecording(on);
#endif
    if (!on) { postEvent(EV_INFO, SEV_INFO, 0, "REC OFF"); return; }
    char list[24] = "";
#if PDB_ENABLED
    pdb::recordList(list, sizeof list);
#endif
    s_recAir = osd::linked();
    s_airChangeMs = millis();
    if (!list[0] && !s_recAir) postEvent(EV_INFO, SEV_WARN, 1, "REC FAIL: NO DVR, AIR UNIT OFF");
    else if (!s_recAir) postEvent(EV_INFO, SEV_WARN, 1, "REC ON %s, NO AIR UNIT", list);
    else if (list[0]) postEvent(EV_INFO, SEV_INFO, 1, "REC ON %s + AIR UNIT", list);
    else postEvent(EV_INFO, SEV_INFO, 1, "REC ON AIR UNIT");
}

// While recording: tell the ground when the air unit drops out or comes back
// (2 s debounce), e.g. its VTX channel switched off or a loose MSP wire.
static void serviceRecording(uint32_t now) {
    if (!io::recording()) return;
    bool air = osd::linked();
    if (air == s_recAir) { s_airChangeMs = now; return; }
    if (now - s_airChangeMs < 2000) return;
    s_recAir = air;
    if (air) postEvent(EV_INFO, SEV_INFO, 1, "REC: AIR UNIT ONLINE");
    else postEvent(EV_INFO, SEV_WARN, 1, "REC WARN: AIR UNIT LOST");
}

// Sensors
static void serviceImu(uint32_t nowUs) {
    if (nowUs - s_lastImuUs < 1000000UL / IMU_RATE_HZ) return;   // 1 kHz, the sensor's output rate
    float dt = (nowUs - s_lastImuUs) * 1e-6f;
    s_lastImuUs = nowUs;
    R.imuSamples++;
    if (dt > 0.05f) dt = 1.0f / IMU_RATE_HZ;              // after a stall

    if (R.sim) {
        s_sim.step(dt);
        // Body frame = learned axis (or Z before calibration).
        const float* ax = R.fc.calibrated() ? R.fc.axisUp() : nullptr;
        float a = s_sim.axialSpecificForce();
        float acc[3] = {0, 0, a};
        if (ax) for (int i = 0; i < 3; i++) acc[i] = ax[i] * a;
        float gyro[3] = {R.fc.gyroBias()[0], R.fc.gyroBias()[1], R.fc.gyroBias()[2]};
        R.fc.onImu(millis(), acc, gyro, dt, false);
        s_simBaroAcc += dt;
        if (s_simBaroAcc >= 1.0f / 64) { s_simBaroAcc = 0; R.fc.onBaro(millis(), s_sim.pressure(), 20.0f); }
        return;
    }

    if (!R.imuOk) {
        // Retry the IMU (less often in flight: begin() blocks ~250 ms)
        uint32_t now = millis();
        uint32_t period = R.fc.inFlight() ? 3000 : 1000;
        if (now - s_lastImuRetryMs > period) {
            s_lastImuRetryMs = now;
            if (imu::begin()) {
                R.imuOk = true;
                s_imuFailStreak = 0;
                R.imuType = imu::type();
                R.fc.setImuHealthy(true);
                postEvent(EV_SENSOR_RECOVER, SEV_WARN, 1, "IMU RECOVERED");
            }
        }
        return;
    }
    ImuReading r;
    if (imu::read(r)) {
        s_imuFailStreak = 0;
        R.imuTempC = r.tempC;
        R.fc.onImu(millis(), r.acc, r.gyro, dt, r.saturated);
    } else if (++s_imuFailStreak > 50) {
        R.imuOk = false;
        R.fc.setImuHealthy(false);
        R.noteError();
        postEvent(EV_SENSOR_FAIL, SEV_CRIT, 1, "IMU FAILED");
    }
}

static void serviceBaro() {
    if (R.sim) return;
    float p, t;
    if (baro::poll(p, t)) R.fc.onBaro(millis(), p, t);
    bool h = baro::healthy();
    if (R.baroOk && !h) {
        R.baroOk = false;
        R.fc.setBaroHealthy(false);
        R.noteError();
        postEvent(EV_SENSOR_FAIL, SEV_CRIT, 2, "BARO FAILED");
    }
    if (!R.baroOk) {
        uint32_t now = millis();
        if (now - s_lastBaroRetryMs > 1000) {
            s_lastBaroRetryMs = now;
            baro::recoverBus();
            if (baro::begin()) {
                R.baroOk = true;
                R.fc.setBaroHealthy(true);
                postEvent(EV_SENSOR_RECOVER, SEV_WARN, 2, "BARO RECOVERED");
            }
        }
    }
}

static void servicePadAndGps() {
    const GpsState& g = R.gps;
    if (g.fix && !s_wasFix) postEvent(EV_GPS_FIX, SEV_INFO, g.sats, "GPS FIX %u SATS", g.sats);
    if (!g.fix && s_wasFix) postEvent(EV_GPS_LOST, SEV_WARN, 0, "GPS FIX LOST");
    s_wasFix = g.fix;

    // Pad position tracks the GPS while sitting on the pad, frozen at launch.
    FlightState st = R.fc.state();
    if (g.fix && (st == FlightState::PAD || st == FlightState::CALIBRATING) && g.sats >= 5) {
        R.padLatE7 = g.latE7;
        R.padLonE7 = g.lonE7;
        R.padPosSet = true;
    }
    if (R.padPosSet && (g.latE7 || g.lonE7))
        geoDistBearing(R.padLatE7, R.padLonE7, g.latE7, g.lonE7, R.padDistM, R.padBearingDeg);

    if (R.power.low && !s_wasLow) postEvent(EV_LOW_BATT, SEV_WARN, (int32_t)(R.power.vbat * 100), "LOW BATTERY %.2fV", R.power.vbat);
    s_wasLow = R.power.low;
}

static void serviceRcSwitches() {
    uint32_t now = millis();
    if (now - R.link.lastRcMs > 1000) return;
    const uint8_t armCh = settings::get().armChannel, findCh = settings::get().findMeChannel;
    if (armCh >= 1 && armCh <= 16) {
        // Arms on the switch's off->on edge, and only after the switch has been
        // seen OFF since boot: a switch left on can't arm the moment the link comes up.
        static bool seenOff = false;
        bool on = R.link.rc[armCh - 1] > 1700;
        if (!on) seenOff = true;
        bool allowed = on ? (seenOff && R.fc.state() == FlightState::PAD) : !R.fc.inFlight();
        if (on != s_rcArmPrev && allowed && on != R.armed) {
            CommandMsg c{CMD_ARM, 0, on ? 1 : 0, 0};
            runCommand(c, "SWITCH");
        }
        s_rcArmPrev = on;
    }
    if (findCh >= 1 && findCh <= 16 && R.link.rc[findCh - 1] > 1700) R.findMe = true;
}

static void serviceSnapshot() {
    uint32_t now = millis();
    if (R.sim) return;                                   // never resume a simulated flight
    if (R.fc.inFlight()) {
        if (now - s_lastSnapMs >= 100) { s_lastSnapMs = now; sys::saveSnapshot(R.fc.snapshot(now)); }
    } else if (s_lastSnapMs) {
        sys::clearSnapshot();
        s_lastSnapMs = 0;
    }
}

static void serviceSim() {
    if (!R.sim) return;
    uint32_t now = millis();
    if (s_sim.landed() && R.fc.state() == FlightState::LANDED) {
        if (s_simEndMs == 0) s_simEndMs = now + 8000;
        if (now > s_simEndMs) {
            R.sim = false;
            R.findMe = false;
            postEvent(EV_INFO, SEV_INFO, 0, "SIMULATION FINISHED");
            R.fc.restartCalibration(now);
        }
    }
}

// Setup
void setup() {
    sys::earlyInit();
#if PDB_ENABLED
    pdb::earlyInit();                      // power board: every channel and the pyro pin LOW at once
#endif
    sys::watchdogBegin(4000);              // generous during init
    R.resetReason = sys::resetReason();
    R.bootCount = sys::bootCount();

    beeper::begin();
    Serial.begin(115200);                  // USB CDC (doesn't block without a host)

    boardcfg::begin();                     // the board's pins, before any driver starts
    settings::begin();                     // saved settings, before anything reads them
    FlightConfig fcfg;
    settings::flightConfig(fcfg);
    R.fc.begin(fcfg);

    R.imuOk = imu::begin();
    R.imuType = imu::type();
    sys::watchdogKick();
    R.baroOk = baro::begin();
    sys::watchdogKick();
    R.flashOk = flashlog::begin();
    logindex::begin();
    sys::watchdogKick();
    R.fc.setImuHealthy(R.imuOk);
    R.fc.setBaroHealthy(R.baroOk);

    power::begin();
    gps::begin();
    link::begin();
    link::onCommand(onLinkCommand);
    osd::begin();
    vtx::begin();
    logger::begin();
    io::begin();
#if PDB_ENABLED
    pdb::begin();                          // saved names, power-up states (VTX on)
#endif
    io::onRecordingChange(onRecording);

    // Rebooted in the air? (watchdog / brown-out / ESD) -> resume the flight.
    FlightComputer::Snapshot snap;
    if (R.resetReason != RST_POWER_ON && sys::loadSnapshot(snap)) {
        R.fc.restore(snap, millis());
        R.warmRestart = true;
        R.armed = true;
        logger::session("WARM RESTART");
    } else {
        sys::clearSnapshot();
        logindex::start(logindex::BOOT);    // a warm restart in flight stays in the same log
        logger::session("BOOT");
    }

    postEvent(EV_BOOT, (R.imuOk && R.baroOk) ? SEV_INFO : SEV_CRIT, R.resetReason, "BOOT %s IMU:%s BARO:%s LOG:%s",
              sys::resetReasonName(R.resetReason), imu::typeName(), R.baroOk ? "OK" : "FAIL", R.flashOk ? "OK" : "FAIL");
    if (!R.imuOk) postEvent(EV_SENSOR_FAIL, SEV_CRIT, 1, "IMU NOT FOUND");
    if (!R.baroOk) postEvent(EV_SENSOR_FAIL, SEV_CRIT, 2, "BARO NOT FOUND");
    if (!R.flashOk) postEvent(EV_SENSOR_FAIL, SEV_CRIT, 3, "LOG FLASH NOT FOUND");

    beeper::chirp((R.imuOk && R.baroOk) ? 1 : 3, 150, 150);
    s_lastImuUs = micros();
    sys::watchdogBegin(WATCHDOG_TIMEOUT_MS);   // (re-begin just sets the reload value)
}

// Loop
void loop() {
    uint32_t t0 = micros();
    uint32_t now = millis();

    // Detection thresholds changed from the configurator: apply on the ground.
    static uint32_t settingsGen = settings::generation();
    if (settingsGen != settings::generation() && !R.fc.inFlight()) {
        settingsGen = settings::generation();
        FlightConfig fcfg = R.fc.config();
        settings::flightConfig(fcfg);
        R.fc.setConfig(fcfg);
    }

    // Arming and starting a recording begin a new log in the list.
    static bool wasArmed = R.armed, wasRec = io::recording();
    if (R.armed && !wasArmed) logindex::start(logindex::ARM);
    if (io::recording() && !wasRec) logindex::start(logindex::RECORD);
    wasArmed = R.armed;
    wasRec = io::recording();

    serviceImu(t0);
    serviceBaro();
    R.fc.tick(now);
    drainFlightEvents();

    gps::poll(R.gps);
    power::poll(R.power);
    servicePadAndGps();
    serviceRcSwitches();
    serviceSnapshot();
    serviceSim();
    io::poll(now);
    serviceRecording(now);

    link::poll();
    R.osdLink = osd::linked();
    osd::poll();
    vtx::poll();

    logger::poll();
    flashlog::poll();
    if (flashlog::full()) {
        static bool told = false;
        if (!told) { told = true; postEvent(EV_LOG_FULL, SEV_WARN, 0, "LOG FLASH FULL"); }
    }

    beeper::poll();
    if (link::bridging()) link::bridgePoll();
    else console::poll();
    sys::watchdogKick();

    uint32_t dt = micros() - t0;
    if (dt > R.loopMaxUs) R.loopMaxUs = dt;
    serviceLoadStats(t0, dt);
}
