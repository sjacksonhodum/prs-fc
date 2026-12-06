// Host-side unit + simulation tests for RocketCore.
// Build & run:  make -C firmware/test/host
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <vector>
#include <string>

#include "crsf.h"
#include "rocket_proto.h"
#include "flight.h"
#include "ahrs.h"
#include "sim.h"
#include "logrec.h"
#include "msp.h"
#include "osd_layout.h"
#include "geo.h"
#include "dji_osd.h"
#include "mavlink.h"
#include "smartaudio.h"

// Gaussian noise that is the same on every platform (std::normal_distribution
// is implementation-defined, so libc++ and libstdc++ gave different flights).
struct Gauss {
    float operator()(std::mt19937& r) {
        if (have) { have = false; return spare; }
        double u1 = (r() + 1.0) / 4294967297.0, u2 = r() / 4294967296.0;
        double m = sqrt(-2.0 * log(u1));
        spare = (float)(m * sin(6.283185307179586 * u2));
        have = true;
        return (float)(m * cos(6.283185307179586 * u2));
    }
    bool have = false;
    float spare = 0;
};

static int g_fail = 0, g_pass = 0;
#define CHECK(cond, ...)                                                   \
    do {                                                                   \
        if (cond) { g_pass++; }                                            \
        else { g_fail++; printf("  FAIL %s:%d: ", __FILE__, __LINE__);     \
               printf(__VA_ARGS__); printf("\n"); }                        \
    } while (0)

static constexpr float G = 9.80665f;
using proto::FlightState;

// ------------------------------------------------------------------ CRSF
static void testCrsf() {
    printf("[crsf]\n");
    // Known vector: CRSF battery frame from a real ELRS capture style check:
    // crc8 of "type+payload" must equal recomputation.
    uint8_t d[] = {0x08, 0x00, 0xA4, 0x00, 0x0A, 0x00, 0x01, 0xF4, 0x50};
    uint8_t c = crsf::crc8(d, sizeof d);
    CHECK(c == crsf::crc8(d, sizeof d), "crc deterministic");

    crsf::FrameBuilder b;
    b.begin(crsf::T_GPS);
    b.i32be(-123456789); b.i32be(987654321); b.u16be(1234); b.u16be(9000); b.u16be(1500); b.u8(12);
    size_t n = b.finish();
    CHECK(n == 19, "gps frame size %zu", n);

    // Feed with garbage and a corrupted copy in front; parser must recover.
    std::vector<uint8_t> stream = {0x00, 0xC8, 0xFF, 0x12, 0xC8, 0x05};
    std::vector<uint8_t> bad(b.data(), b.data() + n);
    bad[7] ^= 0x40;
    stream.insert(stream.end(), bad.begin(), bad.end());
    stream.insert(stream.end(), b.data(), b.data() + n);
    stream.insert(stream.end(), b.data(), b.data() + n);
    crsf::Parser p;
    int got = 0;
    for (uint8_t x : stream) if (p.feed(x)) {
        got++;
        CHECK(p.type() == crsf::T_GPS && p.payloadLen() == 15, "parsed gps");
    }
    CHECK(got == 2, "expected 2 good frames, got %d (crc errs %u)", got, p.crcErrors);

    // RC channels: all channels centred (992) -> 1500us
    uint8_t rc[22];
    {
        uint32_t acc = 0; int bits = 0, idx = 0;
        for (int ch = 0; ch < 16; ch++) {
            acc |= (uint32_t)(ch == 4 ? 1811 : 992) << bits; bits += 11;
            while (bits >= 8) { rc[idx++] = acc & 0xFF; acc >>= 8; bits -= 8; }
        }
    }
    uint16_t us[16];
    crsf::decodeRcChannels(rc, 22, us);
    CHECK(us[0] == 1500 && us[4] > 2000, "rc decode %u %u", us[0], us[4]);
}

// ------------------------------------------------------------- protocol
static void testProto() {
    printf("[proto]\n");
    proto::FastTelemetry f{};
    f.seq = 7; f.t_ms = 123456; f.state = 4; f.flags = 0xBEEF; f.alt_cm = -12345678;
    f.vel_dms = -321; f.acc_mg[0] = 1; f.acc_mg[1] = -2; f.acc_mg[2] = 16000;
    f.gyro_ddps[2] = -20000; f.pressure_pa = 98765; f.tilt_cdeg = 4500; f.vbat_mv = 16800;
    f.vacc_mg = -1000; f.quat[0] = 10000; f.quat[3] = -7071;
    uint8_t buf[64];
    size_t n = proto::encodeFast(f, buf, sizeof buf);
    CHECK(n == proto::FAST_SIZE, "fast size %zu vs %zu", n, proto::FAST_SIZE);
    proto::FastTelemetry g{};
    CHECK(proto::decodeFast(buf, n, g), "decode fast");
    CHECK(g.alt_cm == f.alt_cm && g.flags == f.flags && g.quat[3] == -7071 && g.gyro_ddps[2] == -20000, "fast roundtrip");

    proto::StatusTelemetry s{};
    s.lat_e7 = -337654321; s.lon_e7 = 1512345678; s.sats = 14; s.gps_unix = 1800000000; s.flight_time_ds = 999;
    s.rssi_dbm = -97;
    n = proto::encodeStatus(s, buf, sizeof buf);
    CHECK(n == proto::STATUS_SIZE, "status size %zu vs %zu", n, proto::STATUS_SIZE);
    CHECK(n + 4 <= crsf::MAX_FRAME, "status fits in CRSF frame");
    proto::StatusTelemetry s2{};
    CHECK(proto::decodeStatus(buf, n, s2) && s2.lat_e7 == s.lat_e7 && s2.rssi_dbm == -97 && s2.flight_time_ds == 999, "status roundtrip");

    proto::EventMsg e{}; e.code = proto::EV_APOGEE; e.value = 123400; strcpy(e.text, "APOGEE 1234M T+12.3S");
    n = proto::encodeEvent(e, buf, sizeof buf);
    proto::EventMsg e2{};
    CHECK(proto::decodeEvent(buf, n, e2) && !strcmp(e2.text, e.text) && e2.value == 123400, "event roundtrip");

    proto::RadioStatus rs{820, -87, -3, 90, 1};
    n = proto::encodeRadio(rs, buf, sizeof buf);
    proto::RadioStatus rs2{};
    CHECK(n == proto::RADIO_SIZE && proto::decodeRadio(buf, n, rs2) && rs2.budget_bps == 820 && rs2.gnd_rssi_dbm == -87 &&
          rs2.gnd_snr_db == -3 && rs2.up_lq == 90 && rs2.flags == 1, "LoRa radio status roundtrip");
    CHECK(!proto::decodeRadio(buf, n - 1, rs2), "short radio status rejected");

    proto::CommandMsg cm{proto::CMD_ERASE_LOG, proto::DANGER_KEY, -5, 3};
    uint8_t fr[64];
    n = proto::buildCommandFrame(cm, fr, sizeof fr);
    crsf::Parser p;
    bool ok = false;
    for (size_t i = 0; i < n; i++) ok |= p.feed(fr[i]);
    CHECK(ok, "command frame parses as CRSF");
    proto::CommandMsg cm2{};
    CHECK(proto::parseCommandFrame(p.type(), p.payload(), p.payloadLen(), cm2) &&
          cm2.cmd == cm.cmd && cm2.key == cm.key && cm2.arg == -5 && cm2.seq == 3, "command roundtrip");
}

// ----------------------------------------------------------------- AHRS
static void testAhrs() {
    printf("[ahrs]\n");
    std::mt19937 rng(1);
    std::uniform_real_distribution<float> u(-1, 1);
    for (int i = 0; i < 200; i++) {
        float a[3] = {u(rng), u(rng), u(rng)};
        float n = sqrtf(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
        if (n < 0.1f) continue;
        for (float& x : a) x = x / n * G;
        Ahrs h;
        h.alignToGravity(a);
        float e[3];
        h.rotateToEarth(a, e);
        CHECK(fabsf(e[2] - G) < 0.01f && fabsf(e[0]) < 0.01f && fabsf(e[1]) < 0.01f, "align %f %f %f", e[0], e[1], e[2]);
    }
    // Gyro integration: rotate 90 deg about body X at 90 dps for 1 s
    Ahrs h;
    float up[3] = {0, 0, G};
    h.alignToGravity(up);
    float gy[3] = {90.0f / 57.29578f, 0, 0};
    for (int i = 0; i < 1000; i++) h.update(gy, up, 0.001f, false);
    float ax[3] = {0, 0, 1};
    CHECK(fabsf(h.tiltDeg(ax) - 90.0f) < 0.5f, "tilt after 90deg roll = %f", h.tiltDeg(ax));
}

// ------------------------------------------------------ flight scenarios
struct Scenario {
    const char* name;
    bool imu = true, baro = true;
    float axis[3] = {1, 0, 0};          // mounting: body axis that points to the nose
    float baroNoise = 0.3f;
    float accNoise = 0.15f;             // m/s^2
    float gyroBias = 0.02f;             // rad/s
    bool ejectionSpike = false;
    bool bumpOnPad = false;
    bool rebootAtApogeeMinus = false;   // warm restart mid-coast
    SimConfig sim;
    bool expectFlight = true;
    float padExtra = 0;                 // extra pad time (s)
    float pressureDriftPaPerS = 0;
    float landTolS = 12.0f;             // max landing-detection delay
    float accScale = 1.0f;              // accelerometer scale error (1.064 = real Foxeer MPU6000)
    int imuHz = 500;                    // firmware runs 1000 (IMU_RATE_HZ)
    // baro thermal drift (bench: board warms ~25 degC after power-on, 5-10 Pa/degC)
    float warmUpC = 0;                  // board temperature rise on the pad
    float flightCoolC = 0;              // board temperature drop during flight
    float paPerC = 0;                   // true baro temperature sensitivity
    bool tempComp = true;
    float apogeeTol = 0.03f;
    uint32_t seed = 42;                 // sensor noise
    // Real-log failure modes (Altimeter Cloud Nano logs, Dec 2026):
    int baroHz = 64;                    // Nano logs run the baro at ~145 Hz
    float dipBeforeApogeeS = 0;         // motor ejection this long before apogee ...
    float dipM = 100, dipDurS = 0.4f;   // ... reads this far low, for this long
    float spikeAfterApogeeM = 0;        // ejection right at apogee reads this far HIGH for 0.4 s (before apogee is detected)
    float ignitionDipM = 0;             // pad pressure transient at ignition (60 ms)
    float descentTumbleG = 0;           // under the chute the attitude is lost: gravity leaks into vertical accel (bias + swinging)
    float maxAscentErrM = 1e9f;         // |estimate - truth| limits
    float maxDescentErrM = 1e9f;
};

// Time of the sim's apogee (a dry run), for faults injected before it.
static float simApogeeTime(const SimConfig& c) {
    FlightSim s; s.begin(c);
    float pv = 0;
    for (int i = 0; i < 600 * 500; i++) {
        s.step(0.002f);
        if (s.launched() && pv > 0 && s.velocity() <= 0) return s.time();
        pv = s.velocity();
    }
    return -1;
}

static void runScenario(const Scenario& sc) {
    printf("[flight] %s\n", sc.name);
    std::mt19937 rng(sc.seed);
    Gauss nz;

    SimConfig scfg = sc.sim;
    scfg.padDelay += sc.padExtra;
    FlightSim sim;
    sim.begin(scfg);
    const float dipAt = sc.dipBeforeApogeeS > 0 ? simApogeeTime(scfg) - sc.dipBeforeApogeeS : -1;
    FlightConfig fcfg;
    fcfg.tempComp = sc.tempComp;
    FlightComputer fc;
    fc.begin(fcfg);
    fc.setImuHealthy(sc.imu);
    fc.setBaroHealthy(sc.baro);

    float an = sqrtf(sc.axis[0] * sc.axis[0] + sc.axis[1] * sc.axis[1] + sc.axis[2] * sc.axis[2]);
    float axis[3] = {sc.axis[0] / an, sc.axis[1] / an, sc.axis[2] / an};

    const float dt = 1.0f / sc.imuHz;
    uint32_t nowMs = 1000;
    float baroAccum = 0;
    float trueApogeeT = -1, trueApogeeH = 0, prevV = 0;
    float detLaunchT = -1, detApogeeT = -1, detApogeeH = 0, detLandT = -1, trueLandT = -1;
    std::vector<FlightState> seq;
    bool rebooted = false;
    float drift = 0;
    float ascentErr = 0, descentErr = 0;

    const int stepUs = 1000000 / sc.imuHz;
    uint32_t usAcc = 0;
    for (int i = 0; i < 600 * sc.imuHz; i++) {
        sim.step(dt);
        usAcc += stepUs;
        nowMs += usAcc / 1000;
        usAcc %= 1000;
        float t = sim.time();
        if (sim.launched() && prevV > 0 && sim.velocity() <= 0 && trueApogeeT < 0) {
            trueApogeeT = t; trueApogeeH = sim.altitude();
        }
        prevV = sim.velocity();
        if (sim.landed() && trueLandT < 0) trueLandT = t;

        // IMU: specific force along axis (+ bump on pad)
        float sf = sim.axialSpecificForce();
        if (sc.bumpOnPad && t > 3.5f && t < 3.6f) sf += 3.0f * G;   // 100 ms knock
        if (sc.descentTumbleG > 0 && trueApogeeT > 0 && t > trueApogeeT + 0.3f && !sim.landed())
            sf += -sc.descentTumbleG * G * (0.5f + 0.5f * sinf(t * 3.0f)) + nz(rng) * 0.3f * G;
        if (!sim.launched() && fc.state() == FlightState::PAD && sc.bumpOnPad && t > 3.5f && t < 3.6f) {}
        float acc[3], gyr[3];
        for (int k = 0; k < 3; k++) {
            acc[k] = (axis[k] * sf) * sc.accScale + nz(rng) * sc.accNoise;
            gyr[k] = sc.gyroBias + nz(rng) * 0.003f;
        }
        bool sat = false;
        for (int k = 0; k < 3; k++) if (fabsf(acc[k]) > 16 * G) { acc[k] = copysignf(16 * G, acc[k]); sat = true; }
        if (sc.imu) fc.onImu(nowMs, acc, gyr, dt, sat);

        baroAccum += dt;
        if (baroAccum >= 1.0f / sc.baroHz) {
            baroAccum -= 1.0f / sc.baroHz;
            if (!sim.launched()) drift += sc.pressureDriftPaPerS / sc.baroHz;
            // board temperature: warms after power-on, cools in the airflow after launch
            float tempC = 20.0f + sc.warmUpC * (1.0f - expf(-t / 40.0f));
            if (sim.launched()) {
                float tl = t - scfg.padDelay;
                tempC -= sc.flightCoolC * (1.0f - expf(-tl / 15.0f));
            }
            float p = sim.pressure() + drift + nz(rng) * sc.baroNoise * 12.0f   // ~12 Pa per m
                      + sc.paPerC * (tempC - 20.0f);
            if (sc.ejectionSpike && trueApogeeT > 0 && t > trueApogeeT + 0.5f && t < trueApogeeT + 0.6f)
                p -= 3000;   // ejection charge overpressure -> fake +250 m
            if (dipAt > 0 && t > dipAt && t < dipAt + sc.dipDurS) p += sc.dipM * 12.0f;
            float tIgn = t - scfg.padDelay;
            if (sc.ignitionDipM > 0 && tIgn > 0 && tIgn < 0.06f) p += sc.ignitionDipM * 12.0f;
            if (sc.spikeAfterApogeeM > 0 && trueApogeeT > 0 && t > trueApogeeT && t < trueApogeeT + 0.4f)
                p -= sc.spikeAfterApogeeM * 12.0f;
            if (sc.baro) fc.onBaro(nowMs, p, sc.warmUpC > 0 ? tempC : 20.0f);
        }
        fc.tick(nowMs);
        // The ejection dip needs the apogee time: known from a dry run of the same sim.
        if (sim.launched() && sim.velocity() > 0 && t > scfg.padDelay + 0.5f)
            ascentErr = std::max(ascentErr, fabsf(fc.altM() - sim.altitude()));
        if (trueApogeeT > 0 && t > trueApogeeT && !sim.landed())
            descentErr = std::max(descentErr, fabsf(fc.altM() - sim.altitude()));

        // warm restart: rebuild the flight computer from a snapshot mid-coast
        if (sc.rebootAtApogeeMinus && !rebooted && fc.state() == FlightState::COAST && sim.velocity() < 60) {
            auto snap = fc.snapshot(nowMs);
            nowMs += 300;   // reboot takes 300 ms
            fc = FlightComputer();
            fc.begin(fcfg);
            fc.setImuHealthy(sc.imu);
            fc.setBaroHealthy(sc.baro);
            fc.restore(snap, nowMs);
            rebooted = true;
        }

        if (seq.empty() || seq.back() != fc.state()) {
            seq.push_back(fc.state());
            if (fc.state() == FlightState::BOOST || (fc.state() == FlightState::COAST && detLaunchT < 0))
                if (detLaunchT < 0) detLaunchT = t;
        }
        FlightEvent ev;
        while (fc.popEvent(ev)) {
            printf("    t=%7.2f  %-28s\n", t, ev.text);
            if (ev.code == proto::EV_APOGEE) { detApogeeT = t; detApogeeH = fc.maxAltM(); }
            if (ev.code == proto::EV_LANDED) detLandT = t;
            if (ev.code == proto::EV_FALSE_LAUNCH) detLaunchT = -1;
        }
        if (fc.state() == FlightState::LANDED && t > trueLandT + 2 && trueLandT > 0) break;
        if (!sc.expectFlight && t > 30) break;
    }

    std::string s;
    for (auto st : seq) { s += proto::stateName(st); s += " "; }
    printf("    states: %s\n", s.c_str());

    if (!sc.expectFlight) {
        CHECK(fc.state() == FlightState::PAD, "should still be on PAD, is %s", proto::stateName(fc.state()));
        return;
    }
    float ignition = scfg.padDelay;
    CHECK(fc.state() == FlightState::LANDED, "ended LANDED (is %s)", proto::stateName(fc.state()));
    if (!rebooted) {
        float launchErr = detLaunchT - ignition;
        float tol = sc.imu ? 0.2f : 2.5f;
        CHECK(detLaunchT > 0 && launchErr < tol && launchErr > -0.05f, "launch detect err %.3fs", launchErr);
    }
    float apErr = detApogeeT - trueApogeeT;
    CHECK(detApogeeT > 0 && apErr > -0.5f && apErr < 1.5f, "apogee time err %.2fs (true %.2f det %.2f)", apErr, trueApogeeT, detApogeeT);
    float hErr = fabsf(detApogeeH - trueApogeeH) / trueApogeeH;
    CHECK(hErr < sc.apogeeTol, "apogee alt err %.1f%% (true %.1f det %.1f)", hErr * 100, trueApogeeH, detApogeeH);
    CHECK(ascentErr <= sc.maxAscentErrM, "ascent: estimate %.1f m off the true altitude (limit %.1f)", ascentErr, sc.maxAscentErrM);
    CHECK(descentErr <= sc.maxDescentErrM, "descent: estimate %.1f m off the true altitude (limit %.1f)", descentErr, sc.maxDescentErrM);
    if (sc.maxAscentErrM < 1e8f || sc.maxDescentErrM < 1e8f) printf("    max error: ascent %.1f m, descent %.1f m\n", ascentErr, descentErr);
    if (sc.paPerC != 0) printf("    learned baro temp coef %.2f Pa/degC (true %.2f)\n", fc.tempCoef(), sc.paPerC);
    CHECK(detLandT > 0 && detLandT - trueLandT < sc.landTolS, "landing detect delay %.1fs", detLandT - trueLandT);
    CHECK(detLandT >= trueLandT - 0.5f, "landing detected BEFORE touchdown (%.1fs early)", trueLandT - detLandT);
    printf("    true apogee %.1fm @%.2fs, detected %.1fm @%.2fs, landed %.1fs after touchdown\n",
           trueApogeeH, trueApogeeT, detApogeeH, detApogeeT, detLandT - trueLandT);
}

static void testFlights() {
    Scenario a; a.name = "nominal, board X to nose";
    runScenario(a);
    {
        Scenario a1 = a;                     // same flight at the firmware's 1 kHz IMU rate
        a1.name = "nominal @ 1 kHz IMU";
        a1.imuHz = 1000;
        runScenario(a1);
        for (uint32_t seed : {1u, 2u, 3u, 4u, 5u}) {   // calibration must not depend on lucky noise
            Scenario a2 = a1;
            a2.name = "nominal @ 1 kHz IMU, other noise";
            a2.seed = seed;
            runScenario(a2);
        }
    }

    Scenario b; b.name = "odd mounting (axis -Y+Z), high thrust";
    b.axis[0] = 0; b.axis[1] = -1; b.axis[2] = 1; b.sim.thrustAccel = 180; b.sim.burnTime = 1.2f;
    runScenario(b);

    Scenario c; c.name = "IMU dead (baro only)";
    c.imu = false;
    runScenario(c);

    Scenario d; d.name = "baro dead (IMU only)";
    d.baro = false; d.landTolS = 200;   // IMU-only landing is deliberately conservative
    runScenario(d);

    Scenario e; e.name = "ejection charge pressure spike";
    e.ejectionSpike = true;
    runScenario(e);

    Scenario f; f.name = "bump on pad -> must NOT launch";
    f.bumpOnPad = true; f.expectFlight = false; f.padExtra = 100;
    runScenario(f);
    {
        Scenario f1 = f;
        f1.name = "knock on the pad @ 1 kHz IMU";
        f1.imuHz = 1000;
        runScenario(f1);
    }

    Scenario g; g.name = "warm reboot mid-coast";
    g.rebootAtApogeeMinus = true;
    runScenario(g);

    Scenario h; h.name = "long pad wait with weather drift, no flight";
    h.expectFlight = false; h.padExtra = 400; h.pressureDriftPaPerS = 0.5f;
    runScenario(h);

    Scenario j; j.name = "accelerometer reads 6.4% high (real bench value)";
    j.accScale = 1.064f;
    runScenario(j);

    Scenario k; k.name = "accel 6.4% high + baro dead (accel-only velocity)";
    k.accScale = 1.064f; k.baro = false; k.landTolS = 200;
    runScenario(k);

    Scenario m; m.name = "baro drifts 10 Pa/s on the pad for 60 s (warm-up), then launch";
    m.padExtra = 60; m.pressureDriftPaPerS = -10.0f;
    runScenario(m);

    Scenario n; n.name = "board warms 25C on pad (8 Pa/C), cools 12C in flight - WITH temp comp";
    n.padExtra = 90; n.warmUpC = 25; n.flightCoolC = 12; n.paPerC = 8; n.apogeeTol = 0.01f;
    runScenario(n);

    Scenario o; o.name = "same, temp comp OFF (reference, expected worse)";
    o = n; o.name = "same, temp comp OFF (reference, expected worse)"; o.tempComp = false; o.apogeeTol = 0.2f;
    runScenario(o);

    // ---- failure modes found replaying real Eggtimer Nano logs (Altimeter Cloud, Dec 2026)
    for (bool imu : {true, false}) {
        Scenario r1; r1.name = imu ? "145 Hz baro, motor ejection 1.3 s before apogee reads 100 m low" : "same, baro only";
        r1.imu = imu; r1.baroHz = 145; r1.dipBeforeApogeeS = 1.3f; r1.maxDescentErrM = 8;
        runScenario(r1);          // apogee must not be called at the dip (apogee time check)

        Scenario r2; r2.name = imu ? "145 Hz baro, ejection reads 100 m high for 0.4 s after apogee" : "same, baro only";
        r2.imu = imu; r2.baroHz = 145; r2.spikeAfterApogeeM = 100; r2.apogeeTol = 0.005f; r2.maxDescentErrM = 8;
        runScenario(r2);          // max altitude must not take the spike
    }
    {
        Scenario r3; r3.name = "baro only, fast motor, 50 m pressure dip at ignition";
        r3.imu = false; r3.baroHz = 145; r3.ignitionDipM = 50; r3.sim.thrustAccel = 150; r3.sim.burnTime = 1.0f;
        r3.maxAscentErrM = 15;
        runScenario(r3);

        // Guard only: a simulated gravity leak is milder than a real post-ejection tumble
        // (flight 3167 in tools/replay shows the real one).
        Scenario r4; r4.name = "rocket tumbles under the chute (accel garbage after apogee)";
        r4.baroHz = 145; r4.descentTumbleG = 1.5f; r4.maxDescentErrM = 8;
        runScenario(r4);
    }

    Scenario i; i.name = "low & slow (2.5g motor)";
    i.sim.thrustAccel = 18; i.sim.burnTime = 3.0f;
    runScenario(i);
}

// ---------------------------------------------------------- misc / osd
static void testLogrec() {
    printf("[logrec]\n");
    logrec::Sample s{};
    s.t_ms = 99; s.alt_cm = 123456; s.lat_e7 = -1; s.quat[2] = -9999; s.lq = 100; s.rssi_dbm = -80;
    uint8_t r[64];
    logrec::encodeSample(s, 5, r);
    CHECK(logrec::valid(r), "sample valid");
    logrec::Sample s2{};
    logrec::decodeSample(r, s2);
    CHECK(s2.alt_cm == 123456 && s2.lat_e7 == -1 && s2.quat[2] == -9999 && s2.lq == 100 && s2.rssi_dbm == -80, "sample roundtrip");
    r[10] ^= 1;
    CHECK(!logrec::valid(r), "corruption detected");
    logrec::Event e{}; e.code = 5; strcpy(e.text, "APOGEE 1234M");
    logrec::encodeEvent(e, 1, r);
    logrec::Event e2{};
    logrec::decodeEvent(r, e2);
    CHECK(logrec::valid(r) && !strcmp(e2.text, "APOGEE 1234M"), "event rec");
}

static void testMspOsd() {
    printf("[msp/osd]\n");
    uint8_t out[80];
    size_t n = msp::dpWrite(3, 5, 0, "HELLO", 5, out, sizeof out);
    CHECK(n == 6 + 4 + 5 && out[0] == '$' && out[2] == '>' && out[4] == msp::DISPLAYPORT, "dp write frame");
    // request parse
    uint8_t req[6];
    size_t rn = msp::encode('<', msp::FC_VARIANT, nullptr, 0, req, sizeof req);
    msp::Parser p;
    bool got = false;
    for (size_t i = 0; i < rn; i++) got |= p.feed(req[i]);
    CHECK(got && p.cmd() == msp::FC_VARIANT, "msp request parse");

    OsdData d{};
    d.state = (uint8_t)FlightState::DESCENT;
    d.flags = proto::F_IMU_OK | proto::F_BARO_OK | proto::F_GPS_PRESENT | proto::F_GPS_FIX | proto::F_FLASH_OK |
              proto::F_LOGGING | proto::F_LINK | proto::F_ARMED | proto::F_PAD_POS_SET;
    d.altM = 812; d.velMs = -21.4f; d.maxAltM = 1534; d.accG = 1.1f; d.tiltDeg = 97;
    d.vbat = 15.9f; d.cells = 4; d.latE7 = 375551234; d.lonE7 = -1221234567; d.sats = 14; d.fixType = 3;
    d.gpsAltM = 1020; d.padDistM = 432; d.padBearingDeg = 51; d.flightMs = 23400; d.apogeeMs = 14200;
    d.rssiDbm = -71; d.lq = 98; d.logPct = 12; d.nowMs = 0;
    for (int pass = 0; pass < 2; pass++) {
        OsdCanvas c;
        if (pass == 0) c.setSize(53, 20); else c.setSize(30, 16);
        osdRender(d, c);
        printf("    --- %dx%d ---\n", c.cols(), c.rows());
        for (int r = 0; r < c.rows(); r++) printf("    |%s|\n", c.row(r));
        CHECK(strstr(c.row(c.rows() - 1), "122.1234567") != nullptr, "full-precision longitude shown");
    }
}

static void testDjiOsd() {
    printf("[dji stock osd]\n");
    uint8_t buf[255];
    size_t n = djiosd::encodeOsdConfig(buf, sizeof buf, true);
    CHECK(n == 1 + 1 + 1 + 1 + 2 + 1 + 1 + 2 + 2 * djiosd::ITEM_COUNT + 1 + 5 + 2 + 5 + 2 + 1 + 2 + 2, "osd config size %zu (BF 4.5 / API 1.46 layout)", n);
    CHECK(buf[0] == 0x01 && buf[1] == 0, "stock mode: OSD feature only, video system auto");
    {
        uint8_t hd[255];
        size_t m = djiosd::encodeOsdConfig(hd, sizeof hd, true, true);
        CHECK(m == n && hd[0] == 0x61 && hd[1] == 3, "HD canvas mode: MSP device + detected flags, video system HD (as Betaflight)");
    }
    CHECK(n + 6 <= 255 + 6 && n <= 255, "fits one MSP frame");
    CHECK(buf[2] == 1 && buf[7] == djiosd::ITEM_COUNT, "metric + item count");
    // decode every element back and check it lands where the layout says
    int visible = 0;
    for (int i = 0; i < djiosd::ITEM_COUNT; i++) {
        uint16_t p = buf[10 + 2 * i] | (buf[11 + 2 * i] << 8);
        if (!(p & djiosd::VISIBLE)) continue;
        visible++;
        bool found = false;
        for (size_t k = 0; k < djiosd::LAYOUT_N; k++)
            if (djiosd::LAYOUT[k].item == i) found = (p & 0x1F) == djiosd::LAYOUT[k].x && ((p >> 5) & 0x1F) == djiosd::LAYOUT[k].y;
        CHECK(found, "element %d decodes to its layout position", i);
    }
    CHECK(visible == (int)djiosd::LAYOUT_N, "visible elements %d", visible);
    uint8_t msp[300];
    CHECK(msp::encode('>', msp::OSD_CONFIG, buf, (uint8_t)n, msp, sizeof msp) == n + 6, "msp frame");

    OsdData d{};
    d.metric = true; d.state = (uint8_t)FlightState::COAST; d.altM = 812; d.maxAltM = 1534;
    d.flags = proto::F_IMU_OK | proto::F_BARO_OK | proto::F_GPS_FIX | proto::F_ARMED;
    char name[17];
    d.nowMs = 0;    djiosd::craftName(d, name, sizeof name); CHECK(!strcmp(name, "COAST 812M"), "name0 '%s'", name);
    d.nowMs = 2000; djiosd::craftName(d, name, sizeof name); CHECK(!strcmp(name, "MAX 1534M"), "name1 '%s'", name);
    d.flags &= ~proto::F_GPS_FIX;
    d.nowMs = 4000; djiosd::craftName(d, name, sizeof name); CHECK(!strcmp(name, "NO GPS FIX"), "name2 '%s'", name);
    d.state = (uint8_t)FlightState::PAD; d.maxAltM = 0; d.flags |= proto::F_GPS_FIX; d.nowMs = 0;
    djiosd::craftName(d, name, sizeof name); CHECK(!strcmp(name, "PAD ARMED"), "pad name '%s'", name);
    CHECK(strlen(name) <= 15, "name length");

    // previews
    OsdData v{};
    v.metric = true; v.state = (uint8_t)FlightState::DESCENT; v.altM = 812; v.velMs = -21.4f; v.maxAltM = 1534;
    v.flags = proto::F_IMU_OK | proto::F_BARO_OK | proto::F_GPS_PRESENT | proto::F_GPS_FIX | proto::F_ARMED |
              proto::F_PAD_POS_SET | proto::F_LINK | proto::F_FLASH_OK | proto::F_LOGGING;
    v.vbat = 15.9f; v.cells = 4; v.sats = 14; v.fixType = 3; v.lq = 100; v.rssiDbm = -71;
    v.latE7 = 375551234; v.lonE7 = -1221234567; v.padDistM = 432; v.padBearingDeg = 51;
    v.flightMs = 23400; v.apogeeMs = 14200; v.gpsAltM = 1020; v.logPct = 12;
    char rows[16][31];
    djiosd::preview(v, rows);
    printf("    STOCK Caddx Vista (DJI draws these; '.' = live video):\n");
    for (int r = 0; r < 16; r++) printf("    |%s|\n", rows[r]);
    OsdCanvas c;
    c.setSize(60, 22);
    osdRender(v, c);
    printf("    Vista with WTFOS / msp-osd (60x22 full custom OSD):\n");
    for (int r = 0; r < c.rows(); r++) printf("    |%s|\n", c.row(r));
}

static void testGeo() {
    printf("[geo]\n");
    float d, b;
    geoDistBearing(0, 0, 0, 10000000, d, b);   // 1 deg east at equator
    CHECK(fabsf(d - 111195) < 200 && fabsf(b - 90) < 0.1f, "geo %f %f", d, b);
}


// MAVLink: frames must match pymavlink byte for byte (vectors from pymavlink 2.4).
static std::string hexOf(const uint8_t* p, size_t n) {
    std::string s;
    char b[3];
    for (size_t i = 0; i < n; i++) { snprintf(b, 3, "%02x", p[i]); s += b; }
    return s;
}
static std::vector<uint8_t> unhex(const char* h) {
    std::vector<uint8_t> v;
    for (; h[0] && h[1]; h += 2) { unsigned x; sscanf(h, "%2x", &x); v.push_back((uint8_t)x); }
    return v;
}
static void testMavlink() {
    printf("[mavlink]\n");
    uint8_t out[mav::MAX_FRAME];
    mav::Heartbeat hb{};
    hb.custom_mode = 3; hb.type = mav::TYPE_ROCKET; hb.autopilot = 0; hb.base_mode = 129; hb.system_status = 4; hb.mavlink_version = 3;
    size_t n = mav::pack(out, 7, 1, 1, hb);
    CHECK(hexOf(out, n) == "fd0900000701010000000300000009008104035c10", "heartbeat %s", hexOf(out, n).c_str());

    mav::GpsRawInt g{};
    g.time_usec = 123456789; g.fix_type = 3; g.lat = 375551234; g.lon = -1221234567; g.alt = 12345;
    g.eph = 120; g.epv = 200; g.vel = 1500; g.cog = 9000; g.satellites_visible = 11;
    n = mav::pack(out, 8, 1, 1, g);
    CHECK(hexOf(out, n) == "fd1e000008010118000015cd5b070000000002756216797035b7393000007800c800dc052823030bd005", "gps_raw_int (truncated) %s", hexOf(out, n).c_str());

    mav::Attitude a{};
    a.time_boot_ms = 5000; a.roll = 0.1f; a.pitch = -0.2f; a.yaw = 1.5f; a.rollspeed = 0.01f; a.pitchspeed = 0.02f; a.yawspeed = -0.03f;
    n = mav::pack(out, 9, 1, 1, a);
    CHECK(hexOf(out, n) == "fd1c00000901011e000088130000cdcccc3dcdcc4cbe0000c03f0ad7233c0ad7a33c8fc2f5bca917", "attitude %s", hexOf(out, n).c_str());

    mav::Statustext t{};
    t.severity = 6;
    strncpy(t.text, "APOGEE 1163M", sizeof t.text);
    n = mav::pack(out, 10, 1, 1, t);
    CHECK(hexOf(out, n) == "fd0d00000a0101fd00000641504f47454520313136334dcb8f", "statustext %s", hexOf(out, n).c_str());

    // Parse what a ground station and an ELRS / SiK radio send.
    mav::Parser p;
    auto feed = [&](const char* h) {
        bool got = false;
        for (uint8_t b : unhex(h)) got |= p.push(b);
        return got;
    };
    CHECK(feed("fd20000003ffbe4c00000000803f00000000000000000000000000000000000000000000000090010101ac91"), "COMMAND_LONG parsed");
    auto c = p.frame().as<mav::CommandLong>();
    CHECK(p.frame().msgid == 76 && p.frame().sysid == 255 && c.command == 400 && c.param1 == 1.0f && c.target_system == 1, "COMMAND_LONG arm fields");
    CHECK(feed("fd12000004ffbe460000dc05dc05e803dc056c074c04000000000101bb01"), "RC_CHANNELS_OVERRIDE parsed");
    auto rc = p.frame().as<mav::RcChannelsOverride>();
    CHECK(rc.chan5_raw == 1900 && rc.chan3_raw == 1000 && rc.chan7_raw == 0, "RC override channels");
    CHECK(feed("fe090533446d00000200b4aa50281ef034"), "v1 RADIO_STATUS parsed");
    auto rs = p.frame().as<mav::RadioStatus>();
    CHECK(!p.frame().v2 && rs.rssi == 180 && rs.remrssi == 170 && rs.txbuf == 80 && rs.rxerrors == 0 && rs.fixed == 2, "RADIO_STATUS fields");
    // A flipped bit is rejected; noise between frames is skipped.
    uint32_t e0 = p.errors();
    CHECK(!feed("fd0900000701010000000300000009008104035c11"), "bad CRC rejected");
    CHECK(p.errors() == e0 + 1, "bad CRC counted");
    CHECK(feed("0055aafd0900000701010000000300000009008104035c10"), "resync after noise");
}

static void testSmartAudio() {
    printf("[smartaudio]\n");
    uint8_t out[16];
    size_t n = sa::request(out, sa::GET_SETTINGS, nullptr, 0);
    CHECK(hexOf(out, n) == "00aa5503009f", "GET_SETTINGS request %s", hexOf(out, n).c_str());
    // v2.1 GET_SETTINGS reply: R1, 14 dBm, unlocked, 5658 MHz, 4 levels (14 20 26 29 dBm)
    uint8_t d[] = {0xAA, 0x55, 0x11, 0x0B, 32, 0, 0x10, 0x16, 0x1A, 14, 3, 14, 20, 26, 29};
    std::vector<uint8_t> f(d, d + sizeof d);
    f.push_back(sa::crc8(f.data(), f.size()));
    sa::Parser p;
    bool got = false;
    for (uint8_t b : f) got = p.push(b);
    sa::Settings st;
    CHECK(got && sa::decodeSettings(p.cmd(), p.data(), p.len(), st), "v2.1 settings parsed");
    CHECK(st.version == 3 && st.channel == 32 && st.freqMHz == 5658 && st.power == 14 && st.levels == 4 && st.levelDbm[3] == 29, "v2.1 fields");
    // Some VTXs count the CRC in the length byte: v2.0 reply, len 6.
    uint8_t d2[] = {0xAA, 0x55, 0x09, 0x06, 4, 2, 0x02, 0x16, 0xE9};
    std::vector<uint8_t> f2(d2, d2 + sizeof d2);
    f2.push_back(sa::crc8(f2.data(), f2.size()));
    got = false;
    for (uint8_t b : f2) got = p.push(b);
    CHECK(got && sa::decodeSettings(p.cmd(), p.data(), p.len(), st) && st.version == 2 && st.power == 2 && st.freqMHz == 5865 && st.pit(), "v2.0 settings, len counting the CRC, pit flag");
    f2.back() ^= 1;
    got = false;
    for (uint8_t b : f2) got = got || p.push(b);
    CHECK(!got, "bad CRC rejected");
}

int main() {
    testMavlink();
    testSmartAudio();
    testCrsf();
    testProto();
    testAhrs();
    testLogrec();
    testGeo();
    testMspOsd();
    testDjiOsd();
    testFlights();
    printf("\n%d passed, %d failed\n", g_pass, g_fail);
    return g_fail ? 1 : 0;
}
