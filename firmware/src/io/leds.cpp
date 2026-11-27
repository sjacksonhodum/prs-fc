#include "leds.h"
#include <Adafruit_NeoPixel.h>
#include <math.h>
#include "prs_pins.h"

namespace leds {
namespace {
const LedCfg* s_cfg = nullptr;
Adafruit_NeoPixel* s_strip = nullptr;
Rgb s_shown[PRS_MAX_LEDS];
Rgb s_target[PRS_MAX_LEDS];

struct Override { bool used; uint8_t target; LedEffect effect; uint32_t color; uint32_t until; };
Override s_ov[8];

const uint32_t PHASE_COLORS[8] = {0x909090, 0xFFA000, 0xFF3000, 0xFFE000, 0xFFFFFF, 0x2060FF, 0x00D0FF, 0x00FF40};

inline float wave(uint32_t now, uint32_t period) {
  return (sinf((float)(now % period) / period * 6.2831853f) + 1.0f) * 0.5f;
}
inline Rgb hex(uint32_t c) { return {(uint8_t)(c >> 16), (uint8_t)(c >> 8), (uint8_t)c}; }
inline Rgb scale(Rgb c, float k) { return {(uint8_t)(c.r * k), (uint8_t)(c.g * k), (uint8_t)(c.b * k)}; }
inline Rgb rgb(float r, float g, float b) {
  auto cl = [](float v) { return (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v); };
  return {cl(r), cl(g), cl(b)};
}

Rgb hsv(float h) {
  int i = (int)(h * 6);
  float f = h * 6 - i, q = 1 - f;
  switch (i % 6) {
    case 0: return rgb(255, f * 255, 0);
    case 1: return rgb(q * 255, 255, 0);
    case 2: return rgb(0, 255, f * 255);
    case 3: return rgb(0, q * 255, 255);
    case 4: return rgb(f * 255, 0, 255);
    default: return rgb(255, 0, q * 255);
  }
}

// Returns false for Auto (no override).
bool effectColor(LedEffect e, uint32_t color, uint32_t now, uint8_t i, uint8_t n, Rgb& out) {
  Rgb c = hex(color);
  switch (e) {
    case LedEffect::Solid: out = c; return true;
    case LedEffect::Blink: out = (now % 500 < 250) ? c : Rgb{0, 0, 0}; return true;
    case LedEffect::Breathe: out = scale(c, 0.08f + 0.92f * wave(now, 1600)); return true;
    case LedEffect::Strobe: { uint32_t t = now % 600; out = (t < 40 || (t > 120 && t < 160)) ? c : Rgb{0, 0, 0}; return true; }
    case LedEffect::Rainbow: out = hsv(fmodf(now / 2500.0f + (float)i / (n ? n : 1), 1.0f)); return true;
    case LedEffect::Chase: out = ((now / 120) % (n ? n : 1)) == i ? c : scale(c, 0.05f); return true;
    case LedEffect::Off: out = {0, 0, 0}; return true;
    default: return false;
  }
}

Rgb roleColor(const LedPixelCfg& px, const SystemView& s, uint32_t now) {
  switch (px.role) {
    case LedRole::Off: return {0, 0, 0};
    case LedRole::Solid: return hex(px.color);
    case LedRole::Gps:
      if (s.gpsFix) return {30, 255, 40};
      if (s.gpsSearching) { float k = 0.15f + 0.85f * wave(now, 1400); return rgb(0, 64 * k, 255 * k); }
      return {0, 0, 40};
    case LedRole::Logging:
      if (s.recording || s.logging) { float k = 0.2f + 0.8f * wave(now, 420); return rgb(255 * k, 20, 0); }
      return s.flashOk ? Rgb{30, 120, 0} : Rgb{80, 0, 0};
    case LedRole::Pyro:
      if (s.pyroFired) return {255, 0, 0};
      if (s.pyroLive) return {255, 110, 0};
      if (s.imuOk && s.baroOk) return {0, 160, 60};
      if (s.baroOk) return {60, 150, 0};
      return {90, 0, 0};
    case LedRole::Heartbeat: { float k = 0.2f + 0.8f * wave(now, 1600); return rgb(s.linkUp ? 0 : 60, 200 * k, 70 * k); }
    case LedRole::Phase: return hex(PHASE_COLORS[s.phase & 7]);
    case LedRole::Battery: {
      float f = s.vbatFrac < 0 ? 0 : s.vbatFrac > 1 ? 1 : s.vbatFrac;
      return f > 0.5f ? rgb(255 * (1 - f) * 2, 255, 0) : rgb(255, 255 * f * 2, 0);
    }
    case LedRole::Rail: { uint8_t st = s.rails[(px.param - 1) & 7]; return st == 2 ? Rgb{0, 255, 40} : st == 1 ? Rgb{255, 140, 0} : Rgb{12, 12, 12}; }
    case LedRole::Input: return (s.inputs & (1u << ((px.param - 1) & 7))) ? hex(px.color) : Rgb{0, 0, 0};
    case LedRole::Dvr: return s.dvr ? Rgb{255, 0, 0} : Rgb{16, 0, 0};
  }
  return {0, 0, 0};
}

inline uint8_t approach(uint8_t c, uint8_t t, uint8_t up, uint8_t down) {
  if (c < t) return (uint16_t)c + up > t ? t : c + up;
  if (c > t) return (int16_t)c - down < t ? t : c - down;
  return c;
}
}  // namespace

void begin(const LedCfg& cfg) {
  s_cfg = &cfg;
  uint32_t pin = prsPin(cfg.pin);
  if (!cfg.enabled || pin == NC || !cfg.count) return;
  neoPixelType type = cfg.order == LedOrder::RGB ? NEO_RGB : cfg.order == LedOrder::GRBW ? NEO_GRBW : NEO_GRB;
  s_strip = new Adafruit_NeoPixel(cfg.count, pin, type + NEO_KHZ800);
  s_strip->begin();
  s_strip->clear();
  s_strip->show();
}

void setEffect(uint8_t target, LedEffect e, uint32_t color, uint32_t durationMs, uint32_t nowMs) {
  if (e == LedEffect::Auto) return clearEffects(target);
  for (auto& o : s_ov) if (o.used && (o.target == target || target == 0)) o.used = false;
  for (auto& o : s_ov) {
    if (o.used) continue;
    o = {true, target, e, color, durationMs ? nowMs + durationMs : 0};
    return;
  }
}

void clearEffects(uint8_t target) {
  for (auto& o : s_ov) if (target == 0 || o.target == target) o.used = false;
}

void update(const SystemView& s, uint32_t now) {
  if (!s_cfg || !s_strip) return;
  const LedCfg& c = *s_cfg;
  for (uint8_t i = 0; i < c.count; i++) {
    Rgb col = roleColor(c.pixels[i], s, now);
    for (auto& o : s_ov) {
      if (!o.used) continue;
      if (o.until && (int32_t)(now - o.until) > 0) { o.used = false; continue; }
      if (o.target && o.target != i + 1) continue;
      effectColor(o.effect, o.color, now, i, c.count, col);
    }
    s_target[i] = col;
    s_shown[i] = c.fade ? Rgb{approach(s_shown[i].r, col.r, 90, 60), approach(s_shown[i].g, col.g, 90, 60), approach(s_shown[i].b, col.b, 90, 60)} : col;
    Rgb out = scale(s_shown[i], c.brightnessPct / 100.0f);
    s_strip->setPixelColor(i, s_strip->Color(out.r, out.g, out.b));
  }
  s_strip->show();
}

Rgb colorOf(uint8_t index) { return index < PRS_MAX_LEDS ? s_target[index] : Rgb{0, 0, 0}; }
}  // namespace leds
