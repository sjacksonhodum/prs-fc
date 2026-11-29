// SPI IMU driver: autodetects MPU6000 / MPU6500 / ICM42688P (the Foxeer H743
// shipped with different gyros over its production life).
#pragma once
#include <Arduino.h>

enum ImuType : uint8_t { IMU_NONE = 0, IMU_MPU6000 = 1, IMU_MPU6500 = 2, IMU_ICM42688P = 3 };

struct ImuReading {
    float acc[3];     // m/s^2, board frame
    float gyro[3];    // rad/s, board frame (raw, bias not removed)
    float tempC;
    bool saturated;   // any accel axis at full scale
};

namespace imu {
bool begin();                    // detect + configure, true if found
bool read(ImuReading& r);        // false on SPI/sanity failure
ImuType type();
const char* typeName();
uint32_t errors();
void probe(Print& out);   // console diagnostic
}
