#include "programmer.h"

void Programmer::resetOnArm() { onceMask_ = 0; }

bool Programmer::check(const Condition& c, const SystemView& s) const {
  switch (c.type) {
    case Cond::Recording: return s.recording == (c.a != 0);
    case Cond::Logging: return s.logging == (c.a != 0);
    case Cond::Dvr: return s.dvr == (c.a != 0);
    case Cond::GpsFix: return s.gpsFix == (c.a != 0);
    case Cond::Link: return s.linkUp == (c.a != 0);
    case Cond::SystemIdle: return s.systemIdle == (c.a != 0);
    case Cond::AltAbove: return s.alt > c.a;
    case Cond::AltBelow: return s.alt < c.a;
    case Cond::VbatAbove: return s.vbat * 10 > c.a;  // a in decivolts
    case Cond::Pin: return ((s.inputs >> ((c.a - 1) & 7)) & 1) == (c.b ? 1 : 0);
    case Cond::Rail: return s.rails[(c.a - 1) & 7] == c.b;
  }
  return true;
}

bool Programmer::holds(const Program& p, const SystemView& s) const {
  if (p.phaseMask && !(p.phaseMask & (1u << s.phase))) return false;
  if (p.armed > 0 && !s.armed) return false;
  if (p.armed < 0 && s.armed) return false;
  for (uint8_t k = 0; k < p.nCond; k++) if (!check(p.cond[k], s)) return false;
  return true;
}

void Programmer::schedule(uint8_t i, uint32_t at) {
  const Program& p = progs_[i];
  uint8_t from = 0;
  for (uint8_t k = 0; k <= p.nAct; k++) {
    bool end = k == p.nAct;
    if (!end && p.act[k].type != Act::Wait) continue;
    for (auto& e : q_) {
      if (e.used) continue;
      e = {true, i, from, k, at};
      break;
    }
    if (!end) at += (uint32_t)p.act[k].a;  // wait ms
    from = k + 1;
  }
}

void Programmer::fire(uint8_t i, uint32_t nowMs, const SystemView& s) {
  const Program& p = progs_[i];
  if (!holds(p, s)) return;
  if (p.once && (onceMask_ & (1u << i))) return;
  onceMask_ |= 1u << i;
  schedule(i, nowMs + p.delayMs);
}

void Programmer::emit(Ev e, int32_t p0, uint32_t nowMs, const SystemView& s) {
  for (uint8_t i = 0; i < n_; i++) {
    const Program& p = progs_[i];
    if (!p.enabled || p.event != e) continue;
    if ((e == Ev::PinHigh || e == Ev::PinLow) && p.ep[0] != p0) continue;
    fire(i, nowMs, s);
  }
}

void Programmer::runNow(uint8_t index, uint32_t nowMs) {
  if (index < n_) schedule(index, nowMs);
}

void Programmer::tick(uint32_t nowMs, const SystemView& s) {
  for (uint8_t i = 0; i < n_; i++) {
    const Program& p = progs_[i];
    if (!p.enabled) continue;
    bool lv;
    switch (p.event) {
      case Ev::AltAbove: lv = s.phase >= PH_BOOST && s.alt > p.ep[0]; break;
      case Ev::AltBelow: lv = s.phase >= PH_APOGEE && s.phase < PH_LANDED && s.alt < p.ep[0]; break;
      case Ev::VbatBelow: lv = s.vbat > 1 && s.vbat * 10 < p.ep[0]; break;
      case Ev::Aux:
      case Ev::AuxOff: {
        // ep: channel, min us, max us. Entering / leaving the range is the edge.
        uint16_t v = s.ch[(p.ep[0] - 1) & 15];
        bool in = v >= p.ep[1] && v <= p.ep[2];
        lv = p.event == Ev::Aux ? in : !in;
        if (!levelInit_[i]) { levelInit_[i] = true; level_[i] = lv; }  // no edge at boot
        break;
      }
      case Ev::Every:
        if (nowMs - lastEvery_[i] >= (uint32_t)p.ep[0] * 1000u && holds(p, s)) {
          lastEvery_[i] = nowMs;
          schedule(i, nowMs + p.delayMs);
        }
        continue;
      default: continue;
    }
    if (lv && !level_[i]) fire(i, nowMs, s);  // edge: condition became true
    level_[i] = lv;
  }
  for (auto& e : q_) {
    if (!e.used || (int32_t)(nowMs - e.at) < 0) continue;
    e.used = false;
    const Program& p = progs_[e.prog];
    for (uint8_t k = e.from; k < e.to; k++) if (run_) run_(p.act[k]);
  }
}
