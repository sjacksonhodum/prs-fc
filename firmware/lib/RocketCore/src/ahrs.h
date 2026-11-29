// Attitude estimator.
//
// On the pad: Mahony complementary filter (gyro + accelerometer gravity
// reference). Once launched the accelerometer no longer measures gravity
// (thrust, drag), so the filter switches to PURE gyro integration using the
// gyro bias measured while sitting still on the pad. That is the standard
// approach for rockets and gives good tilt-from-vertical through coast.
//
// Frames: body = sensor/board frame after chip alignment.
//         earth = Z up (gravity reference), yaw arbitrary (no magnetometer).
#pragma once
#include <stdint.h>

class Ahrs {
public:
    void reset();
    // Set orientation so the measured specific force (body) maps to earth +Z.
    void alignToGravity(const float acc[3]);
    // gyro rad/s (bias already removed), acc m/s^2. useAccel = pad mode.
    void update(const float gyro[3], const float acc[3], float dt, bool useAccel);

    void rotateToEarth(const float vb[3], float ve[3]) const;
    // Angle between a body-frame axis and earth up, degrees.
    float tiltDeg(const float axisBody[3]) const;
    void euler(float& rollRad, float& pitchRad, float& yawRad) const;

    float q[4] = {1, 0, 0, 0};   // w, x, y, z  (body -> earth)
    bool valid = false;
    float gRef = 9.80665f;       // this sensor's 1 g (set from calibration)
    float kp = 1.0f;             // Mahony gains (pad only)
    float ki = 0.02f;

private:
    float integ_[3] = {0, 0, 0};
    void normalize();
};
