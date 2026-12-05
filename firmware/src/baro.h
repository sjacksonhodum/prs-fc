// Barometer on the board config's I2C pins, autodetected:
//   DPS310 / SPL06 (64 Hz), BMP280 / BME280 (~45 Hz), BMP388 / BMP390 (50 Hz),
//   BMP581 / BMP585 (50 Hz), LPS22HB / LPS22HH (75-100 Hz), MS5611 / MS5607 (~22 Hz). Includes I2C bus
// recovery (clocks out a stuck slave) and re-initialisation on failure.
#pragma once
#include <Arduino.h>

namespace baro {
bool begin();
// Polls the sensor. Returns true when a NEW pressure sample is available.
bool poll(float& pressurePa, float& tempC);
bool healthy();
uint32_t errors();
void recoverBus();
uint8_t coefSrc();
uint8_t productId();
const char* typeName();
}
