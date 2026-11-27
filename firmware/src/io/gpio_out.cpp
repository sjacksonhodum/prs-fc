#include "gpio_out.h"
#include <Arduino.h>
#include "prs_pins.h"

namespace gpio_out {
namespace {
const OutputCfg* s_cfg = nullptr;
uint8_t s_n = 0;
uint32_t s_pin[PRS_MAX_IO];
bool s_on[PRS_MAX_IO];
uint32_t s_pulseEnd[PRS_MAX_IO];

void apply(uint8_t i) {
  const OutputCfg& c = s_cfg[i];
  if (!c.enabled || s_pin[i] == NC) return;
  if (c.mode == OutMode::Pwm) {
    // analogWrite uses the pad's timer; duty is inverted for active-low loads
    uint32_t duty = s_on[i] ? (uint32_t)c.dutyPct * 255 / 100 : 0;
    analogWrite(s_pin[i], c.activeHigh ? duty : 255 - duty);
    return;
  }
  bool level = s_on[i] == c.activeHigh;
  if (c.openDrain) {
    // open-drain: only ever pull low, float otherwise
    if (level) pinMode(s_pin[i], INPUT);
    else { pinMode(s_pin[i], OUTPUT_OPEN_DRAIN); digitalWrite(s_pin[i], LOW); }
  } else {
    digitalWrite(s_pin[i], level ? HIGH : LOW);
  }
}
}  // namespace

void begin(const OutputCfg* cfg, uint8_t n) {
  s_cfg = cfg;
  s_n = n > PRS_MAX_IO ? PRS_MAX_IO : n;
  for (uint8_t i = 0; i < s_n; i++) {
    s_pin[i] = cfg[i].enabled ? prsPin(cfg[i].pin) : NC;
    s_on[i] = cfg[i].bootOn;
    s_pulseEnd[i] = 0;
    if (s_pin[i] == NC) continue;
    if (cfg[i].mode == OutMode::Pwm) analogWriteFrequency(cfg[i].freqHz);
    else if (!cfg[i].openDrain) pinMode(s_pin[i], OUTPUT);
    apply(i);
  }
}

void set(uint8_t id, bool on) {
  if (id < 1 || id > s_n) return;
  s_on[id - 1] = on;
  s_pulseEnd[id - 1] = 0;
  apply(id - 1);
}

void toggle(uint8_t id) {
  if (id >= 1 && id <= s_n) set(id, !s_on[id - 1]);
}

void pulse(uint8_t id, uint32_t nowMs) {
  if (id < 1 || id > s_n) return;
  set(id, true);
  s_pulseEnd[id - 1] = nowMs + s_cfg[id - 1].pulseMs;
  if (s_pulseEnd[id - 1] == 0) s_pulseEnd[id - 1] = 1;
}

void service(uint32_t nowMs) {
  for (uint8_t i = 0; i < s_n; i++) {
    if (s_pulseEnd[i] && (int32_t)(nowMs - s_pulseEnd[i]) >= 0) set(i + 1, false);
  }
}

bool state(uint8_t id) { return id >= 1 && id <= s_n && s_on[id - 1]; }

uint8_t mask() {
  uint8_t m = 0;
  for (uint8_t i = 0; i < s_n; i++) if (s_on[i]) m |= 1u << i;
  return m;
}
}  // namespace gpio_out
