#include "sim.h"
#include <math.h>

static constexpr float G = 9.80665f;

void FlightSim::step(float dt) {
    t_ += dt;
    float tf = t_ - cfg_.padDelay;               // time since ignition
    if (tf < 0 || landed_) { a_ = 0; v_ = 0; return; }
    launched_ = true;

    float a;
    if (tf < cfg_.burnTime) {
        a = cfg_.thrustAccel - cfg_.dragK * v_ * fabsf(v_);
    } else if (v_ > 0 && h_ > 0) {
        a = -G - cfg_.dragK * v_ * v_;
    } else {
        // Descending under a chute: relax toward the target rate.
        float target = (h_ > cfg_.mainAlt) ? -cfg_.drogueRate : -cfg_.mainRate;
        a = (target - v_) * 2.0f;                // first-order chute dynamics
        if (a > 3 * G) a = 3 * G;                // chute opening shock limit
        if (a < -G) a = -G;
    }
    a_ = a;
    v_ += a * dt;
    h_ += v_ * dt;
    if (h_ <= 0 && tf > cfg_.burnTime) { h_ = 0; v_ = 0; a_ = 0; landed_ = true; }
    if (h_ < 0) h_ = 0;
}

float FlightSim::axialSpecificForce() const {
    // Specific force = true accel - gravity vector, projected on the axis.
    return a_ + G;
}

float FlightSim::pressure() const {
    return cfg_.groundPa * powf(1.0f - h_ / 44330.77f, 5.255877f);
}
