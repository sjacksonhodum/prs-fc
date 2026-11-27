#include "gpio_in.h"
#include <Arduino.h>
#include "prs_pins.h"

namespace gpio_in {
namespace {
const InputCfg* s_cfg = nullptr;
uint8_t s_n = 0;
uint32_t s_pin[PRS_MAX_IO];
volatile bool s_level[PRS_MAX_IO];
volatile uint32_t s_lastHighMs[PRS_MAX_IO];
volatile uint32_t s_edges[PRS_MAX_IO];
bool s_reported[PRS_MAX_IO];

inline void onEdge(uint8_t i) {
  bool raw = digitalRead(s_pin[i]) == HIGH;
  bool v = s_cfg[i].invert ? !raw : raw;
  if (v != s_level[i]) {
    s_level[i] = v;
    s_edges[i] = s_edges[i] + 1;
  }
  if (v) s_lastHighMs[i] = millis();
}

// One trampoline per input, since attachInterrupt takes a plain function.
template <uint8_t I> void isr() { onEdge(I); }
void (*const ISRS[PRS_MAX_IO])() = {isr<0>, isr<1>, isr<2>, isr<3>, isr<4>, isr<5>, isr<6>, isr<7>};
}  // namespace

void begin(const InputCfg* cfg, uint8_t n) {
  s_cfg = cfg;
  s_n = n > PRS_MAX_IO ? PRS_MAX_IO : n;
  for (uint8_t i = 0; i < s_n; i++) {
    s_pin[i] = cfg[i].enabled ? prsPin(cfg[i].pin) : NC;
    s_level[i] = false;
    s_edges[i] = 0;
    s_lastHighMs[i] = 0;
    s_reported[i] = false;
    if (s_pin[i] == NC) continue;
    pinMode(s_pin[i], cfg[i].pull == Pull::Up ? INPUT_PULLUP : cfg[i].pull == Pull::Down ? INPUT_PULLDOWN : INPUT);
    onEdge(i);  // initial level
    attachInterrupt(digitalPinToInterrupt(s_pin[i]), ISRS[i], CHANGE);
  }
}

bool level(uint8_t id) { return id >= 1 && id <= s_n && s_level[id - 1]; }

bool shown(uint8_t id, uint32_t nowMs) {
  if (id < 1 || id > s_n) return false;
  uint8_t i = id - 1;
  if (s_level[i]) return true;
  return s_lastHighMs[i] && (nowMs - s_lastHighMs[i]) < s_cfg[i].stretchMs;
}

uint32_t edges(uint8_t id) { return (id >= 1 && id <= s_n) ? s_edges[id - 1] : 0; }

uint8_t mask(uint32_t nowMs) {
  uint8_t m = 0;
  for (uint8_t i = 0; i < s_n; i++) if (shown(i + 1, nowMs)) m |= 1u << i;
  return m;
}

int8_t takeEdge(uint8_t id, uint32_t nowMs) {
  if (id < 1 || id > s_n) return 0;
  bool now = shown(id, nowMs);
  if (now == s_reported[id - 1]) return 0;
  s_reported[id - 1] = now;
  return now ? 1 : -1;
}
}  // namespace gpio_in
