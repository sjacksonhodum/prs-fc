// Flight computer core: calibration, altitude/velocity estimation and the
// flight state machine. Hardware independent, so it is unit-tested on the PC
// with simulated flights (firmware/test/host).
#pragma once
#include <stdint.h>
#include "ahrs.h"
#include "rocket_proto.h"

struct FlightConfig {
    // Calibration
    uint32_t calStillMs        = 2000;   // must be still this long to calibrate
    uint32_t calTimeoutMs      = 20000;  // give up waiting for stillness, calibrate anyway
    float    calAccTolG        = 0.05f;  // |acc| must stay within this of its running mean (steadiness)
    float    calAccRangeG      = 0.20f;  // and within 1g +- this (sanity: sensors are off by a few %)
    float    calGyroTolDps     = 4.0f;   // max gyro rate while still

    // Launch detection (either path triggers)
    float    launchAccelG      = 2.5f;   // axial specific force
    uint32_t launchAccelMs     = 80;     // sustained for
    float    launchAltM        = 25.0f;  // baro backup path: altitude AND
    float    launchVelMs       = 12.0f;  //                   velocity
    uint32_t falseLaunchMs     = 3000;   // after accel-launch, must have climbed by:
    float    falseLaunchAltM   = 5.0f;

    // Burnout
    float    burnoutAccelG     = 0.5f;   // axial specific force below this
    uint32_t burnoutMs         = 60;
    uint32_t boostMaxMs        = 15000;  // force COAST after this

    // Apogee
    uint32_t apogeeLockoutMs   = 2000;   // no apogee before this (from launch)
    float    apogeeDropM       = 10.0f;  // baro backup: this far below max ...
    uint32_t apogeeDropMs      = 500;    // ... for this long (an ejection spike is shorter)
    uint32_t apogeeVelNegMs    = 100;    // velocity < 0 for this long

    // Landing
    float    landedVelMs       = 2.5f;
    float    landedAltRangeM   = 3.0f;   // alt must stay within this window ...
    uint32_t landedMs          = 5000;   // ... for this long
    uint32_t landedMinAfterApogeeMs = 3000;

    // Estimation
    float    baroNoiseM        = 0.35f;  // 1-sigma baro altitude noise
    float    accelNoise        = 1.5f;   // m/s^2 process noise when IMU is good
    float    accelNoiseNoImu   = 25.0f;  // m/s^2 when no IMU (baro only)
    float    machVelMs         = 200.0f; // above this, baro is distrusted (shock waves)
    // Baro outliers are ignored this long before the filter re-syncs to the baro:
    uint32_t baroGateMs        = 1500;   // near apogee and under the chute (ejection spikes last < 0.5 s)
    uint32_t baroGateFastMs    = 300;    // on the pad, in boost and when fast (the climb outruns the filter)
    float    baroGateFastVelMs = 40.0f;  // 'fast'
    float    padPressureTauS   = 60.0f;  // slow ground-pressure tracking on pad
    bool     tempComp          = true;   // learn + correct baro temperature drift
    float    tempCoefMax       = 40.0f;  // Pa/degC sanity clamp
};

struct FlightEvent {
    proto::EventCode code;
    proto::EventSeverity sev;
    int32_t value;
    char text[33];
};

class FlightComputer {
public:
    void begin(const FlightConfig& cfg);
    // New thresholds without resetting the state (on the ground).
    void setConfig(const FlightConfig& cfg) { cfg_ = cfg; }
    const FlightConfig& config() const { return cfg_; }

    // Sensor inputs. acc = specific force in body frame (m/s^2, ~+9.8 up at
    // rest), gyro = rad/s RAW (bias is removed internally).
    void onImu(uint32_t nowMs, const float acc[3], const float gyro[3], float dt, bool saturated);
    void onBaro(uint32_t nowMs, float pressurePa, float tempC);
    void tick(uint32_t nowMs);

    void setImuHealthy(bool ok) { imuOk_ = ok; }
    void setBaroHealthy(bool ok) { baroOk_ = ok; }

    // Commands
    bool zeroBaro();                       // PAD only
    void restartCalibration(uint32_t nowMs);

    // Warm-restart recovery (rebooted in the air)
    struct Snapshot {
        uint8_t state;
        float groundPa;
        float axisUp[3];
        float gyroBias[3];
        float maxAltM;
        float maxVelMs;
        float velMs;
        float gCal;
        float tempCoef;
        float tRef;
        uint32_t flightMs;   // time since launch when saved
        uint32_t apogeeFlightMs;
    };
    Snapshot snapshot(uint32_t nowMs) const;
    void restore(const Snapshot& s, uint32_t nowMs);

    // Events (drained by main loop)
    bool popEvent(FlightEvent& e);

    // ---- outputs
    proto::FlightState state() const { return state_; }
    bool inFlight() const {
        return state_ == proto::FlightState::BOOST || state_ == proto::FlightState::COAST ||
               state_ == proto::FlightState::DESCENT;
    }
    float altM() const { return h_; }
    float velMs() const { return v_; }
    float baroAltM() const { return baroAlt_; }
    float maxAltM() const { return maxAlt_; }
    float maxVelMs() const { return maxVel_; }
    float maxAccG() const { return maxAccG_; }
    float vertAccMs2() const { return vAcc_; }
    float axialG() const { return axialG_; }
    float tiltDeg() const { return tilt_; }
    float groundPa() const { return groundPa_; }
    float pressurePa() const { return lastPa_; }
    float baroTempC() const { return lastTempC_; }
    const float* axisUp() const { return axisUp_; }
    const float* gyroBias() const { return gyroBias_; }
    float gCal() const { return gCal_; }
    float tempCoef() const { return tempCoef_; }     // learned baro drift, Pa/degC
    const Ahrs& ahrs() const { return ahrs_; }
    uint32_t launchMs() const { return launchMs_; }
    uint32_t flightTimeMs(uint32_t now) const;
    uint32_t apogeeTimeMs() const { return apogeeFlightMs_; }   // launch->apogee, 0 if not yet
    float descentRateMs() const { return -v_; }
    bool calibrated() const { return calibrated_; }
    float lastAcc[3] = {0, 0, 0};          // body specific force (m/s^2)
    float lastGyro[3] = {0, 0, 0};         // bias-corrected rad/s
    bool accSaturated = false;

    static float pressureToAltitude(float p, float p0);

private:
    void setState(proto::FlightState s, uint32_t now);
    void emit(proto::EventCode c, proto::EventSeverity sev, int32_t v, const char* fmt, ...);
    void kfPredict(float a, float dt);
    void kfUpdate(float z, float r, uint32_t now);
    // The accelerometer drives the filter only from the pad to apogee: after
    // ejection the attitude (gyro-only in flight) can't be trusted.
    bool imuInKf() const;
    void kfReset(float h);
    void finishCalibration(uint32_t now, bool forced);
    void updateLaunchDetect(uint32_t now, float dt);
    void updateLandedWindow(uint32_t now);
    void learnTempCoef(float p, float tC);

    FlightConfig cfg_;
    proto::FlightState state_ = proto::FlightState::BOOT;
    Ahrs ahrs_;
    bool imuOk_ = false, baroOk_ = false;

    // calibration accumulators
    bool calibrated_ = false;
    uint32_t calStartMs_ = 0, calStillStartMs_ = 0;
    double calAcc_[3], calGyro_[3], calPa_;
    uint32_t calN_ = 0, calPaN_ = 0;

    float axisUp_[3] = {0, 0, 1};
    float gCal_ = 9.80665f;            // this accelerometer's own reading of 1 g (from calibration)
    float calAnRef_ = 0;              // sum of |acc| during the still window
    float calAnF_ = 0, calGyroF_ = 0;  // |acc| and gyro rate smoothed over ~20 ms for the still test
    bool calFiltInit_ = false;
    // baro temperature compensation
    bool tcInit_ = false;
    float tRef_ = 0, tempCoef_ = 0;
    float tcMeanT_ = 0, tcMeanP_ = 0, tcVarT_ = 0, tcCovTP_ = 0;
    float gyroBias_[3] = {0, 0, 0};
    float groundPa_ = 101325.0f;
    float lastPa_ = 0, lastTempC_ = 0;
    float baroAlt_ = 0;

    // Kalman [h, v]
    float h_ = 0, v_ = 0;
    float P_[2][2] = {{100, 0}, {0, 100}};
    uint32_t baroRejects_ = 0;
    uint32_t rejectSinceMs_ = 0;
    uint32_t dropSinceMs_ = 0;        // baro backup apogee: when the baro first read apogeeDropM below max      // first baro sample of the current run of rejections
    uint32_t lastBaroMs_ = 0;
    uint32_t lastPredictMs_ = 0;
    bool needKfInit_ = false;
    float restoredVel_ = 0;
    uint32_t velBlankUntilMs_ = 0;

    float vAcc_ = 0, axialG_ = 0, tilt_ = 0;
    float maxAlt_ = 0, maxVel_ = 0, maxAccG_ = 0;

    // detection timers
    uint32_t launchCandMs_ = 0;
    uint32_t launchMs_ = 0;
    bool launchByAccel_ = false;
    uint32_t burnCandMs_ = 0;
    uint32_t velNegStartMs_ = 0;
    uint32_t apogeeMs_ = 0;
    uint32_t apogeeFlightMs_ = 0;
    uint32_t stateMs_ = 0;
    uint32_t stillSinceMs_ = 0;

    // landing window (min/max over a sliding window, 1 s buckets)
    static constexpr int LW = 8;
    float lwMin_[LW], lwMax_[LW];
    uint32_t lwBucket_ = 0xFFFFFFFF;
    uint32_t landedCandMs_ = 0;

    // event queue
    static constexpr int EQ = 16;
    FlightEvent events_[EQ];
    uint8_t evHead_ = 0, evTail_ = 0;
};
