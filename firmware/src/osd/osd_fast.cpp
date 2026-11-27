#include "osd_fast.h"
#include <string.h>

namespace osd_fast {
namespace {
int8_t s_last = -1;  // -1 = never drawn
}

void frame(const DebugInputCfg& cfg, bool high, OsdWriter& out) {
  if (!cfg.shown) { s_last = -1; return; }
  if (s_last == (high ? 1 : 0)) return;
  s_last = high ? 1 : 0;
  // Same text as the configurator element: "LED HIGH" / "LED ●" / "LED 1"
  uint8_t buf[12];
  uint8_t n = 0;
  for (const char* p = cfg.label; *p && n < 7; p++) buf[n++] = (uint8_t)(*p >= 'a' && *p <= 'z' ? *p - 32 : *p);
  if (n) buf[n++] = ' ';
  switch (cfg.style) {
    case DebugStyle::Dot: buf[n++] = high ? SYM_DOT : SYM_RING; break;
    case DebugStyle::Bit: buf[n++] = high ? '1' : '0'; break;
    default: {
      const char* v = high ? "HIGH" : "LOW ";  // padded so LOW clears the H
      for (const char* p = v; *p; p++) buf[n++] = (uint8_t)*p;
    }
  }
  while (n < 12) buf[n++] = ' ';
  out.write(cfg.x, cfg.y, buf, n);
}
}  // namespace osd_fast
