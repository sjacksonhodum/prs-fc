// SPI IMU driver. Autodetects (by WHO_AM_I / CHIP_ID):
//   MPU6000, MPU6500, MPU9250/9255, ICM-20600/20601/20602/20608/20689/20690
//   ICM-42688-P, ICM-42605, ICM-42622, ICM-42686-P, IIM-42652
//   BMI270, BMI160
//   LSM6DSL, LSM6DSO/DSOX, LSM6DSR, ISM330DHCX
// All run at ~1 kHz, +-16 g (+-32 g on the ICM-20601) and +-2000 dps.
#pragma once
#include <Arduino.h>

// Logged as a number: keep the values.
enum ImuType : uint8_t { IMU_NONE = 0, IMU_MPU6000 = 1, IMU_MPU6500 = 2, IMU_ICM42688P = 3, IMU_BMI270 = 4, IMU_BMI160 = 5, IMU_LSM6DS = 6 };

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
const char* typeName();          // the exact chip, e.g. "ICM20602"
uint32_t errors();
void probe(Print& out);   // console diagnostic
}
