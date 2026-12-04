// Barometer on the board config's I2C pins: DPS310 / SPL06 (64 Hz, x4) or
// BMP280 / BME280 (~45 Hz), addresses 0x76 and 0x77. Includes I2C bus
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
