// Simple 1-D rocket flight simulator. Used by:
//   * the host unit tests (validate launch/burnout/apogee/landing detection)
//   * the on-board SIM mode (bench test of telemetry, OSD and logging
//     without launching anything; every packet is flagged F_SIM)
#pragma once
#include <stdint.h>

struct SimConfig {
    float thrustAccel   = 80.0f;    // m/s^2 net upward accel during burn (~8 g)
    float burnTime      = 2.5f;     // s
    float dragK         = 0.0006f;  // drag decel = k * v^2  (1/m)
    float drogueRate    = 22.0f;    // m/s descent under drogue
    float mainAlt       = 150.0f;   // m, main chute opens here
    float mainRate      = 6.0f;     // m/s under main
    float padDelay      = 5.0f;     // s sitting on the pad before ignition
    float groundPa      = 101325.0f;
    float tiltDeg       = 3.0f;     // constant tilt of the axis during ascent
};

class FlightSim {
public:
    void begin(const SimConfig& c) { cfg_ = c; t_ = 0; h_ = 0; v_ = 0; a_ = 0; landed_ = false; launched_ = false; }

    // Advance by dt seconds.
    void step(float dt);

    float time() const { return t_; }
    float altitude() const { return h_; }
    float velocity() const { return v_; }
    float trueAccel() const { return a_; }             // earth vertical, m/s^2
    float axialSpecificForce() const;                  // what an axial accelerometer reads
    float pressure() const;                            // Pa at current altitude
    bool landed() const { return landed_; }
    bool launched() const { return launched_; }
    const SimConfig& cfg() const { return cfg_; }

private:
    SimConfig cfg_;
    float t_ = 0, h_ = 0, v_ = 0, a_ = 0;
    bool landed_ = false, launched_ = false;
};
