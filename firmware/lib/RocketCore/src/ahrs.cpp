#include "ahrs.h"
#include <math.h>

static constexpr float G = 9.80665f;

void Ahrs::reset() {
    q[0] = 1; q[1] = q[2] = q[3] = 0;
    integ_[0] = integ_[1] = integ_[2] = 0;
    valid = false;
}

void Ahrs::normalize() {
    float n = sqrtf(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    if (n < 1e-6f || n != n) { reset(); return; }
    for (int i = 0; i < 4; i++) q[i] /= n;
}

void Ahrs::alignToGravity(const float acc[3]) {
    float n = sqrtf(acc[0] * acc[0] + acc[1] * acc[1] + acc[2] * acc[2]);
    if (n < 1e-3f) { reset(); return; }
    float a[3] = {acc[0] / n, acc[1] / n, acc[2] / n};
    // Rotation taking a -> z=(0,0,1): axis = a x z, cos = a.z
    float ax = a[1];          // a x z = (a1*1 - a2*0, a2*0 - a0*1, 0) = (a1, -a0, 0)
    float ay = -a[0];
    float c = a[2];
    if (c < -0.9999f) {        // upside down: 180 deg about X
        q[0] = 0; q[1] = 1; q[2] = 0; q[3] = 0;
    } else {
        // q = [1 + c, axis] normalised  (half-angle trick)
        q[0] = 1.0f + c;
        q[1] = ax;
        q[2] = ay;
        q[3] = 0;
        normalize();
    }
    integ_[0] = integ_[1] = integ_[2] = 0;
    valid = true;
}

void Ahrs::update(const float gyro[3], const float acc[3], float dt, bool useAccel) {
    if (dt <= 0 || dt > 0.1f) return;
    float gx = gyro[0], gy = gyro[1], gz = gyro[2];

    if (useAccel) {
        float an = sqrtf(acc[0] * acc[0] + acc[1] * acc[1] + acc[2] * acc[2]);
        // Only trust the accelerometer when it is close to 1 g.
        if (an > 0.85f * gRef && an < 1.15f * gRef) {
            float ax = acc[0] / an, ay = acc[1] / an, az = acc[2] / an;
            // Estimated "up" in body frame = third row of R(q)  (R^T * ez)
            float vx = 2 * (q[1] * q[3] - q[0] * q[2]);
            float vy = 2 * (q[0] * q[1] + q[2] * q[3]);
            float vz = q[0] * q[0] - q[1] * q[1] - q[2] * q[2] + q[3] * q[3];
            // error = measured x estimated
            float ex = ay * vz - az * vy;
            float ey = az * vx - ax * vz;
            float ez = ax * vy - ay * vx;
            integ_[0] += ki * ex * dt;
            integ_[1] += ki * ey * dt;
            integ_[2] += ki * ez * dt;
            gx += kp * ex + integ_[0];
            gy += kp * ey + integ_[1];
            gz += kp * ez + integ_[2];
        }
    }

    // q_dot = 0.5 * q (x) (0, g)
    float hw = 0.5f * dt;
    float q0 = q[0], q1 = q[1], q2 = q[2], q3 = q[3];
    q[0] += (-q1 * gx - q2 * gy - q3 * gz) * hw;
    q[1] += ( q0 * gx + q2 * gz - q3 * gy) * hw;
    q[2] += ( q0 * gy - q1 * gz + q3 * gx) * hw;
    q[3] += ( q0 * gz + q1 * gy - q2 * gx) * hw;
    normalize();
}

void Ahrs::rotateToEarth(const float v[3], float o[3]) const {
    float w = q[0], x = q[1], y = q[2], z = q[3];
    float r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - w * z),     r02 = 2 * (x * z + w * y);
    float r10 = 2 * (x * y + w * z),     r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - w * x);
    float r20 = 2 * (x * z - w * y),     r21 = 2 * (y * z + w * x),     r22 = 1 - 2 * (x * x + y * y);
    o[0] = r00 * v[0] + r01 * v[1] + r02 * v[2];
    o[1] = r10 * v[0] + r11 * v[1] + r12 * v[2];
    o[2] = r20 * v[0] + r21 * v[1] + r22 * v[2];
}

float Ahrs::tiltDeg(const float axis[3]) const {
    float e[3];
    rotateToEarth(axis, e);
    float n = sqrtf(e[0] * e[0] + e[1] * e[1] + e[2] * e[2]);
    if (n < 1e-6f) return 0;
    float c = e[2] / n;
    if (c > 1) c = 1;
    if (c < -1) c = -1;
    return acosf(c) * 57.2957795f;
}

void Ahrs::euler(float& roll, float& pitch, float& yaw) const {
    float w = q[0], x = q[1], y = q[2], z = q[3];
    roll = atan2f(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
    float s = 2 * (w * y - z * x);
    if (s > 1) s = 1;
    if (s < -1) s = -1;
    pitch = asinf(s);
    yaw = atan2f(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}
