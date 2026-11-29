// Infineon DPS310 barometer on I2C1 (address 0x76, 0x77 tried as fallback).
// Pressure 64 Hz x4 oversampling, temperature 16 Hz. Includes I2C bus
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
}
