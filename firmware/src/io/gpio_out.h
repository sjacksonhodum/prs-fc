#pragma once
// Motor pads and spare pins as GPIO outputs: on/off, timed pulse, or PWM.
#include "prs_config.h"

namespace gpio_out {
void begin(const OutputCfg* cfg, uint8_t n);
void set(uint8_t id, bool on);            // id is 1-based
void toggle(uint8_t id);
void pulse(uint8_t id, uint32_t nowMs);   // on for cfg.pulseMs, then off
void service(uint32_t nowMs);             // ends pulses
bool state(uint8_t id);
uint8_t mask();                           // bit n = output n+1 on
}
