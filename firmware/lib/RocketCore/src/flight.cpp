#include "flight.h"
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

using proto::FlightState;
using namespace proto;

static constexpr float G = 9.80665f;
static constexpr float RAD2DEG = 57.2957795f;

float FlightComputer::pressureToAltitude(float p, float p0) {
    if (p <= 0 || p0 <= 0) return 0;
    return 44330.77f * (1.0f - powf(p / p0, 0.190263f));
}

void FlightComputer::begin(const FlightConfig& cfg) {
    cfg_ = cfg;
    state_ = FlightState::BOOT;
    ahrs_.reset();
    calibrated_ = false;
    h_ = v_ = 0;
    maxAlt_ = maxVel_ = maxAccG_ = 0;
    evHead_ = evTail_ = 0;
    launchMs_ = 0;
    apogeeMs_ = apogeeFlightMs_ = 0;
}

// Events
void FlightComputer::emit(EventCode c, EventSeverity sev, int32_t v, const char* fmt, ...) {
    uint8_t next = (evHead_ + 1) % EQ;
    if (next == evTail_) evTail_ = (evTail_ + 1) % EQ;   // drop oldest
    FlightEvent& e = events_[evHead_];
    e.code = c;
    e.sev = sev;
    e.value = v;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(e.text, sizeof(e.text), fmt, ap);
    va_end(ap);
    evHead_ = next;
}

bool FlightComputer::popEvent(FlightEvent& e) {
    if (evHead_ == evTail_) return false;
    e = events_[evTail_];
    evTail_ = (evTail_ + 1) % EQ;
    return true;
}

void FlightComputer::setState(FlightState s, uint32_t now) {
    state_ = s;
    stateMs_ = now;
}

uint32_t FlightComputer::flightTimeMs(uint32_t now) const {
    if (launchMs_ == 0) return 0;
    if (state_ == FlightState::PAD || state_ == FlightState::CALIBRATING || state_ == FlightState::BOOT) return 0;
    return now - launchMs_;
}

// Kalman
void FlightComputer::kfReset(float h) {
    h_ = h;
    v_ = 0;
    P_[0][0] = 1.0f; P_[0][1] = 0; P_[1][0] = 0; P_[1][1] = 1.0f;
    baroRejects_ = 0;
    rejectSinceMs_ = 0;
}

bool FlightComputer::imuInKf() const {
    return imuOk_ && ahrs_.valid && state_ != FlightState::DESCENT && state_ != FlightState::LANDED;
}

void FlightComputer::kfPredict(float a, float dt) {
    if (dt <= 0 || dt > 0.5f) return;
    h_ += v_ * dt + 0.5f * a * dt * dt;
    v_ += a * dt;
    bool useImu = imuInKf();
    float s = useImu ? cfg_.accelNoise : cfg_.accelNoiseNoImu;
    if (accSaturated) s *= 4.0f;   // accel clipped: real accel is larger than measured
    float q = s * s;
    float dt2 = dt * dt, dt3 = dt2 * dt, dt4 = dt3 * dt;
    float p00 = P_[0][0] + dt * (P_[1][0] + P_[0][1]) + dt2 * P_[1][1] + q * dt4 * 0.25f;
    float p01 = P_[0][1] + dt * P_[1][1] + q * dt3 * 0.5f;
    float p11 = P_[1][1] + q * dt2;
    P_[0][0] = p00; P_[0][1] = p01; P_[1][0] = p01; P_[1][1] = p11;
}

void FlightComputer::kfUpdate(float z, float r, uint32_t now) {
    float y = z - h_;
    float S = P_[0][0] + r;
    float sig = sqrtf(S);
    // Outlier gate: ejection charges and transonic shocks throw the baro off by
    // tens of metres for a few hundred ms. Ignore it for up to baroGateMs (time,
    // not samples: the baro rate varies by chip) before deciding the baro is
    // right and the estimate wrong.
    if (fabsf(y) > 6.0f * sig && fabsf(y) > 5.0f) {
        if (baroRejects_++ == 0) rejectSinceMs_ = now;
        bool fast = state_ == FlightState::PAD || state_ == FlightState::BOOST || fabsf(v_) > cfg_.baroGateFastVelMs ||
                    (state_ == FlightState::COAST && flightTimeMs(now) < cfg_.apogeeLockoutMs);
        if (now - rejectSinceMs_ < (fast ? cfg_.baroGateFastMs : cfg_.baroGateMs)) return;
        // Persistently disagreeing: trust the baro again (re-sync).
        P_[0][0] += y * y;
        S = P_[0][0] + r;
    }
    baroRejects_ = 0;
    float k0 = P_[0][0] / S;
    float k1 = P_[1][0] / S;
    h_ += k0 * y;
    v_ += k1 * y;
    float p00 = P_[0][0] - k0 * P_[0][0];
    float p01 = P_[0][1] - k0 * P_[0][1];
    float p11 = P_[1][1] - k1 * P_[0][1];
    P_[0][0] = p00; P_[0][1] = p01; P_[1][0] = p01; P_[1][1] = p11;
}

// Calibration
void FlightComputer::restartCalibration(uint32_t now) {
    setState(FlightState::CALIBRATING, now);
    calibrated_ = false;
    calStartMs_ = now;
    calStillStartMs_ = now;
    calFiltInit_ = false;
    for (int i = 0; i < 3; i++) { calAcc_[i] = 0; calGyro_[i] = 0; }
    calPa_ = 0;
    calN_ = calPaN_ = 0;
    maxAlt_ = maxVel_ = maxAccG_ = 0;
    launchMs_ = 0;
    apogeeMs_ = apogeeFlightMs_ = 0;
}

void FlightComputer::finishCalibration(uint32_t now, bool forced) {
    if (calN_ > 0) {
        float a[3];
        for (int i = 0; i < 3; i++) {
            a[i] = (float)(calAcc_[i] / calN_);
            gyroBias_[i] = (float)(calGyro_[i] / calN_);
        }
        float n = sqrtf(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
        if (n > 0.5f * G) {
            for (int i = 0; i < 3; i++) axisUp_[i] = a[i] / n;
            ahrs_.alignToGravity(a);
            if (n > 0.8f * G && n < 1.2f * G) gCal_ = n;   // learn this sensor's 1 g
            ahrs_.gRef = gCal_;
        }
    } else {
        // No IMU: assume board Z is up (only matters for display).
        axisUp_[0] = 0; axisUp_[1] = 0; axisUp_[2] = 1;
        gyroBias_[0] = gyroBias_[1] = gyroBias_[2] = 0;
        ahrs_.reset();
    }
    if (calPaN_ > 0) groundPa_ = (float)(calPa_ / calPaN_);
    else if (lastPa_ > 0) groundPa_ = lastPa_;
    kfReset(0);
    calibrated_ = true;
    maxAlt_ = maxVel_ = maxAccG_ = 0;
    setState(FlightState::PAD, now);
    emit(EV_CALIBRATED, forced ? SEV_WARN : SEV_INFO, (int32_t)groundPa_,
         forced ? "CAL FORCED (MOVING?) P0=%.0f" : "CAL OK P0=%.0fPA", groundPa_);
}

// Inputs
void FlightComputer::onImu(uint32_t now, const float acc[3], const float gyroRaw[3], float dt, bool sat) {
    accSaturated = sat;
    for (int i = 0; i < 3; i++) lastAcc[i] = acc[i];
    float an = sqrtf(acc[0] * acc[0] + acc[1] * acc[1] + acc[2] * acc[2]);

    if (state_ == FlightState::CALIBRATING) {
        float gmax = 0;
        for (int i = 0; i < 3; i++) {
            float d = fabsf(gyroRaw[i]) * RAD2DEG;
            if (d > gmax) gmax = d;
        }
        // "Still" = steady reading, NOT exactly 9.81: real accelerometers are
        // a few % off (the Foxeer's MPU6000 read 1.064 g on the bench).
        // Compare against the running mean so sensor noise doesn't reset it.
        // Judged on ~20 ms averages: at 1 kHz a single noisy sample would
        // otherwise restart the window every second or so. A knock lasts longer.
        if (!calFiltInit_) { calAnF_ = an; calGyroF_ = gmax; calFiltInit_ = true; }
        float k = dt > 0 ? dt / (0.02f + dt) : 1.0f;
        calAnF_ += k * (an - calAnF_);
        calGyroF_ += k * (gmax - calGyroF_);
        float ref = calN_ > 0 ? calAnRef_ / calN_ : calAnF_;
        bool still = fabsf(calAnF_ - ref) < cfg_.calAccTolG * G && fabsf(calAnF_ / G - 1.0f) < cfg_.calAccRangeG &&
                     calGyroF_ < cfg_.calGyroTolDps;
        if (!still) {
            for (int i = 0; i < 3; i++) { calAcc_[i] = 0; calGyro_[i] = 0; }
            calN_ = 0;
            calAnRef_ = 0;
            calPa_ = 0;
            calPaN_ = 0;
            calStillStartMs_ = now;
        } else {
            for (int i = 0; i < 3; i++) { calAcc_[i] += acc[i]; calGyro_[i] += gyroRaw[i]; }
            calAnRef_ += an;
            calN_++;
            if (now - calStillStartMs_ >= cfg_.calStillMs && calN_ > 50) finishCalibration(now, false);
        }
        for (int i = 0; i < 3; i++) lastGyro[i] = gyroRaw[i];
        return;
    }
    if (!calibrated_) return;

    float g[3];
    for (int i = 0; i < 3; i++) { g[i] = gyroRaw[i] - gyroBias_[i]; lastGyro[i] = g[i]; }

    bool padMode = (state_ == FlightState::PAD || state_ == FlightState::LANDED);
    ahrs_.update(g, acc, dt, padMode);

    axialG_ = (acc[0] * axisUp_[0] + acc[1] * axisUp_[1] + acc[2] * axisUp_[2]) / gCal_;
    if (ahrs_.valid) {
        float e[3];
        ahrs_.rotateToEarth(acc, e);
        vAcc_ = (e[2] - gCal_) * (G / gCal_);      // gravity removed, scale-corrected
        tilt_ = ahrs_.tiltDeg(axisUp_);
    } else {
        vAcc_ = 0;
    }

    // Stationary tracker (landing fallback without baro)
    float gmag = sqrtf(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]) * RAD2DEG;
    bool still = fabsf(an / gCal_ - 1.0f) < 0.1f && gmag < 10.0f;
    if (!still) stillSinceMs_ = now;

    if (imuInKf()) {
        float a = vAcc_;
        // On the pad the rocket cannot move: clamp tiny accel noise so the
        // filter doesn't wander between baro updates.
        if (state_ == FlightState::PAD && fabsf(a) < 0.3f * G) a = 0;
        kfPredict(a, dt);
        lastPredictMs_ = now;
    }

    if (inFlight()) {
        float ag = an / gCal_;
        if (ag > maxAccG_) maxAccG_ = ag;
    }

    if (state_ == FlightState::PAD) updateLaunchDetect(now, dt);

    if (state_ == FlightState::BOOST && imuOk_) {
        if (axialG_ < cfg_.burnoutAccelG) {
            if (burnCandMs_ == 0) burnCandMs_ = now;
            if (now - burnCandMs_ >= cfg_.burnoutMs) {
                setState(FlightState::COAST, now);
                emit(EV_BURNOUT, SEV_INFO, (int32_t)(v_ * 10), "BURNOUT V=%.0fM/S H=%.0fM", v_, h_);
            }
        } else {
            burnCandMs_ = 0;
        }
    }
}

void FlightComputer::updateLaunchDetect(uint32_t now, float) {
    if (!imuOk_) return;
    if (axialG_ > cfg_.launchAccelG) {
        if (launchCandMs_ == 0) launchCandMs_ = now;
        if (now - launchCandMs_ >= cfg_.launchAccelMs) {
            launchMs_ = launchCandMs_;      // back-date to first sample over threshold
            launchByAccel_ = true;
            burnCandMs_ = 0;
            velNegStartMs_ = 0;
            setState(FlightState::BOOST, now);
            emit(EV_LAUNCH, SEV_INFO, (int32_t)(axialG_ * 100), "LAUNCH! %.1fG", axialG_);
        }
    } else {
        launchCandMs_ = 0;
    }
}

// Learn the baro's temperature sensitivity (Pa per degC) while the rocket sits
// still: the board heats up 20+ degC after power-on, which is plenty of signal.
// Measured on the Foxeer H743: ~5-10 Pa/degC (0.4-0.8 m/degC). Exponentially
// weighted regression of pressure on temperature, ~2 min memory.
void FlightComputer::learnTempCoef(float p, float tC) {
    if (!tcInit_) {
        tcInit_ = true;
        tRef_ = tC;
        tcMeanT_ = tC;
        tcMeanP_ = p;
        tcVarT_ = tcCovTP_ = 0;
        return;
    }
    const float w = 1.0f / (64.0f * 120.0f);
    float dT = tC - tcMeanT_;
    float dP = p - tcMeanP_;
    tcMeanT_ += w * dT;
    tcMeanP_ += w * dP;
    tcVarT_ = (1 - w) * (tcVarT_ + w * dT * dT);
    tcCovTP_ = (1 - w) * (tcCovTP_ + w * dT * dP);
    // Only trust it once the temperature has actually moved (sd > ~0.7 degC).
    if (tcVarT_ > 0.5f) {
        float k = tcCovTP_ / tcVarT_;
        if (k > cfg_.tempCoefMax) k = cfg_.tempCoefMax;
        if (k < -cfg_.tempCoefMax) k = -cfg_.tempCoefMax;
        tempCoef_ = k;
    }
}

void FlightComputer::onBaro(uint32_t now, float pRaw, float tC) {
    if (pRaw < 1000.0f || pRaw > 120000.0f) return;    // physically impossible -> ignore
    lastTempC_ = tC;
    // Learn on the ground while motionless; frozen in flight.
    bool groundStill = (state_ == FlightState::CALIBRATING) ||
                       (state_ == FlightState::PAD && (!imuOk_ || (now - stillSinceMs_) > 2000));
    if (cfg_.tempComp && groundStill) learnTempCoef(pRaw, tC);
    float p = pRaw;
    if (cfg_.tempComp && tcInit_) p = pRaw - tempCoef_ * (tC - tRef_);
    lastPa_ = p;

    if (state_ == FlightState::CALIBRATING) {
        calPa_ += p;
        calPaN_++;
        return;
    }
    if (!calibrated_) return;

    uint32_t prevBaroMs = lastBaroMs_;
    lastBaroMs_ = now;
    baroAlt_ = pressureToAltitude(p, groundPa_);

    if (needKfInit_) {          // after warm restart
        kfReset(baroAlt_);
        v_ = restoredVel_;
        P_[1][1] = 400.0f;            // velocity uncertain (+-20 m/s)
        needKfInit_ = false;
        return;
    }

    // Without a usable IMU, propagate the filter here (constant velocity).
    if (!imuInKf()) {
        float dt = prevBaroMs > 0 ? (now - prevBaroMs) * 0.001f : 0;
        kfPredict(0, dt);
    }

    // Ground-pressure tracking on the pad. The baro drifts as the board warms
    // up (measured ~5 Pa/degC on the Foxeer H743 = ~0.4 m/degC) and with the
    // weather. A rocket the IMU says is motionless cannot be climbing, so
    // while it's still on the pad the zero follows the baro, however far
    // off it has drifted. Without an IMU, only small offsets are tracked.
    if (state_ == FlightState::PAD && prevBaroMs > 0) {
        float dt = (now - prevBaroMs) * 0.001f;
        bool imuStill = imuOk_ && (now - stillSinceMs_) > 2000;
        bool track = imuStill ? true : (fabsf(v_) < 1.0f && fabsf(baroAlt_) < 5.0f);
        if (track) {
            float tau = imuStill ? cfg_.padPressureTauS * 0.25f : cfg_.padPressureTauS;
            float a = dt / tau;
            if (a > 0.05f) a = 0.05f;
            groundPa_ += (p - groundPa_) * a;
            baroAlt_ = pressureToAltitude(p, groundPa_);
            if (imuStill) {
                // keep the filter glued to zero too
                h_ += (baroAlt_ - h_) * a;
            }
        }
    }

    float sigma = cfg_.baroNoiseM;
    uint32_t ft = flightTimeMs(now);
    if (fabsf(v_) > cfg_.machVelMs) sigma *= 30.0f;                       // transonic
    if (state_ == FlightState::BOOST && ft < 600) sigma *= 10.0f;          // ignition transient
    if (!imuInKf()) sigma *= 0.5f;                                         // baro is all we have
    if (baroOk_) kfUpdate(baroAlt_, sigma * sigma, now);

    // Baro-only launch detection (backup when IMU is dead or mounted wrong).
    if (state_ == FlightState::PAD && baroOk_ && h_ > cfg_.launchAltM && v_ > cfg_.launchVelMs) {
        // Estimate launch time from current velocity (rough).
        uint32_t back = (uint32_t)(1000.0f * h_ / (v_ > 1 ? v_ : 1));
        if (back > 5000) back = 5000;
        launchMs_ = now - back;
        launchByAccel_ = false;
        burnCandMs_ = 0;
        velNegStartMs_ = 0;
        setState(imuOk_ ? FlightState::BOOST : FlightState::COAST, now);
        emit(EV_LAUNCH, SEV_WARN, (int32_t)h_, "LAUNCH (BARO) H=%.0fM", h_);
    }
}

// Tick
void FlightComputer::updateLandedWindow(uint32_t now) {
    uint32_t b = now / 1000;
    if (b != lwBucket_) {
        // Fill skipped buckets too (loop stall) so the window stays coherent.
        if (lwBucket_ == 0xFFFFFFFF || b - lwBucket_ > LW) {
            for (int i = 0; i < LW; i++) { lwMin_[i] = 1e9f; lwMax_[i] = -1e9f; }
        } else {
            for (uint32_t k = lwBucket_ + 1; k <= b; k++) { lwMin_[k % LW] = 1e9f; lwMax_[k % LW] = -1e9f; }
        }
        lwBucket_ = b;
    }
    int i = b % LW;
    if (h_ < lwMin_[i]) lwMin_[i] = h_;
    if (h_ > lwMax_[i]) lwMax_[i] = h_;
}

void FlightComputer::tick(uint32_t now) {
    if (state_ == FlightState::BOOT) {
        restartCalibration(now);
        return;
    }

    if (state_ == FlightState::CALIBRATING) {
        // Baro-only calibration when the IMU is unavailable.
        if (!imuOk_ && calPaN_ >= 20 && now - calStartMs_ >= cfg_.calStillMs) {
            calN_ = 0;
            finishCalibration(now, false);
        } else if (now - calStartMs_ >= cfg_.calTimeoutMs) {
            finishCalibration(now, true);
        }
        return;
    }

    if (!calibrated_) return;

    if (inFlight()) {
        if (h_ > maxAlt_) maxAlt_ = h_;
        if (v_ > maxVel_) maxVel_ = v_;
    }

    uint32_t ft = flightTimeMs(now);

    // False-launch rejection: an accel-triggered launch must actually climb.
    if (launchByAccel_ && (state_ == FlightState::BOOST || state_ == FlightState::COAST) &&
        ft >= cfg_.falseLaunchMs && baroOk_) {
        launchByAccel_ = false;   // only check once
        if (maxAlt_ < cfg_.falseLaunchAltM) {
            setState(FlightState::PAD, now);
            launchMs_ = 0;
            maxAlt_ = maxVel_ = maxAccG_ = 0;
            kfReset(baroAlt_);
            emit(EV_FALSE_LAUNCH, SEV_WARN, 0, "FALSE LAUNCH REJECTED");
            return;
        }
    }

    if (state_ == FlightState::BOOST) {
        bool timeout = ft > cfg_.boostMaxMs;
        // No IMU: call burnout once velocity is clearly falling.
        bool noImuBurn = !imuOk_ && ft > 1500 && v_ < maxVel_ - 5.0f;
        if (timeout || noImuBurn) {
            setState(FlightState::COAST, now);
            emit(EV_BURNOUT, SEV_WARN, (int32_t)(v_ * 10), timeout ? "BURNOUT (TIMEOUT)" : "BURNOUT (BARO)");
        }
    }

    // Apogee: from COAST, or from BOOST if velocity is clearly negative
    // (burnout missed for any reason).
    if ((state_ == FlightState::COAST || state_ == FlightState::BOOST) && ft >= cfg_.apogeeLockoutMs && !needKfInit_) {
        bool velNeg = false;
        if (v_ < 0 && (int32_t)(now - velBlankUntilMs_) >= 0) {
            if (velNegStartMs_ == 0) velNegStartMs_ = now;
            velNeg = (now - velNegStartMs_) >= cfg_.apogeeVelNegMs;
        } else {
            velNegStartMs_ = 0;
        }
        // Baro backup: the baro (as accepted by the outlier gate) stays well
        // below the peak. A single sample isn't enough: ejection charges and
        // transonic shocks make short dips.
        bool below = baroOk_ && !needKfInit_ && baroRejects_ == 0 && maxAlt_ > cfg_.apogeeDropM &&
                     baroAlt_ < maxAlt_ - cfg_.apogeeDropM && fabsf(v_) < cfg_.machVelMs;
        if (!below) dropSinceMs_ = 0;
        else if (dropSinceMs_ == 0) dropSinceMs_ = now;
        bool dropped = below && now - dropSinceMs_ >= cfg_.apogeeDropMs;
        if (velNeg || dropped) {
            apogeeMs_ = now;
            apogeeFlightMs_ = ft;
            setState(FlightState::DESCENT, now);
            emit(EV_APOGEE, SEV_INFO, (int32_t)(maxAlt_ * 100), "APOGEE %.0fM T+%.1fS", maxAlt_, ft * 0.001f);
        }
    }

    if (state_ == FlightState::DESCENT) {
        updateLandedWindow(now);
        bool landed = false;
        if (now - apogeeMs_ >= cfg_.landedMinAfterApogeeMs) {
            if (baroOk_) {
                float mn = 1e9f, mx = -1e9f;
                int nb = (int)(cfg_.landedMs / 1000);
                if (nb > LW - 1) nb = LW - 1;
                if (nb < 2) nb = 2;
                uint32_t b = now / 1000;
                for (int k = 0; k < nb; k++) {
                    int i = (b - k) % LW;
                    if (lwMin_[i] < mn) mn = lwMin_[i];
                    if (lwMax_[i] > mx) mx = lwMax_[i];
                }
                // The altitude window itself bounds velocity (3 m in 5 s), so the
                // filter velocity check is only a loose sanity check.
                bool calm = (mx - mn) < cfg_.landedAltRangeM && fabsf(v_) < cfg_.landedVelMs * 2;
                if (calm) {
                    if (landedCandMs_ == 0) landedCandMs_ = now;
                    landed = (now - landedCandMs_) >= cfg_.landedMs;
                } else {
                    landedCandMs_ = 0;
                }
            } else if (imuOk_) {
                // A steady descent under a chute looks exactly like sitting
                // still to an accelerometer, so also require enough time to
                // have come down at a slow (8 m/s) average rate. Late is
                // harmless here; early would drop the log rate mid-descent.
                uint32_t minDescentMs = (uint32_t)(maxAlt_ / 8.0f * 1000.0f);
                if (minDescentMs > 600000) minDescentMs = 600000;
                landed = (now - stillSinceMs_) > 10000 && (now - apogeeMs_) > minDescentMs;
            } else {
                landed = (now - apogeeMs_) > 300000;     // nothing works: assume after 5 min
            }
        }
        if (landed) {
            setState(FlightState::LANDED, now);
            emit(EV_LANDED, SEV_INFO, (int32_t)(ft / 100), "LANDED T+%.0fS MAX %.0fM", ft * 0.001f, maxAlt_);
        }
    }
}

// Commands
bool FlightComputer::zeroBaro() {
    if (state_ != FlightState::PAD || lastPa_ <= 0) return false;
    groundPa_ = lastPa_;
    baroAlt_ = 0;
    kfReset(0);
    return true;
}

FlightComputer::Snapshot FlightComputer::snapshot(uint32_t now) const {
    Snapshot s;
    s.state = (uint8_t)state_;
    s.groundPa = groundPa_;
    for (int i = 0; i < 3; i++) { s.axisUp[i] = axisUp_[i]; s.gyroBias[i] = gyroBias_[i]; }
    s.maxAltM = maxAlt_;
    s.maxVelMs = maxVel_;
    s.velMs = v_;
    s.gCal = gCal_;
    s.tempCoef = tempCoef_;
    s.tRef = tRef_;
    s.flightMs = flightTimeMs(now);
    s.apogeeFlightMs = apogeeFlightMs_;
    return s;
}

void FlightComputer::restore(const Snapshot& s, uint32_t now) {
    state_ = (FlightState)s.state;
    stateMs_ = now;
    groundPa_ = s.groundPa;
    for (int i = 0; i < 3; i++) { axisUp_[i] = s.axisUp[i]; gyroBias_[i] = s.gyroBias[i]; }
    maxAlt_ = s.maxAltM;
    maxVel_ = s.maxVelMs;
    gCal_ = (s.gCal > 0.8f * G && s.gCal < 1.2f * G) ? s.gCal : G;
    if (s.tempCoef == s.tempCoef && fabsf(s.tempCoef) <= cfg_.tempCoefMax && s.tRef > -50 && s.tRef < 100) {
        tempCoef_ = s.tempCoef;
        tRef_ = s.tRef;
        tcInit_ = true;
    }
    launchMs_ = now - s.flightMs;
    if (launchMs_ == 0) launchMs_ = 1;
    apogeeFlightMs_ = s.apogeeFlightMs;
    apogeeMs_ = s.apogeeFlightMs ? now : 0;
    launchByAccel_ = false;
    calibrated_ = true;
    // Orientation is unknown after a reboot in the air; the KF runs on baro.
    ahrs_.reset();
    needKfInit_ = true;
    restoredVel_ = s.velMs;
    velBlankUntilMs_ = now + 1500;   // let the filter settle before trusting velocity
    velNegStartMs_ = 0;
    landedCandMs_ = 0;
    lwBucket_ = 0xFFFFFFFF;
    emit(EV_WARM_RESTART, SEV_CRIT, (int32_t)s.state, "REBOOT IN FLIGHT - RECOVERED %s", stateName(state_));
}
