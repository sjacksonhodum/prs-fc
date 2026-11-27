#pragma once
// The Programmer ("when this, if that, do these"). Mirrors the trigger engine
// in web/src/sim/fc-sim.js: events fire programs, conditions gate them, and
// actions run in order with "wait" steps splitting them into timed segments.
// Fixed-size, no heap.
#include <stdint.h>
#include "prs_state.h"

enum class Ev : uint8_t {
  Boot, Arm, Disarm, RecordStart, RecordStop, RecordTimeout, TimeoutWarning,
  Launch, Burnout, Apogee, DrogueDeploy, MainDeploy, Landed,
  AltAbove, AltBelow, VbatBelow, RailChange, RxLost, RxRestored, Aux, AuxOff,
  GpsFix, GpsLost, LogFull, DvrStart, DvrStop, PinHigh, PinLow, Every,
};

enum class Cond : uint8_t { Recording, Logging, Dvr, GpsFix, Link, SystemIdle, AltAbove, AltBelow, VbatAbove, Pin, Rail };

enum class Act : uint8_t {
  Wait, Dvr, Gpio, Led, Rail, RailAll, SystemIdle, SystemWake, Record, Log, LogMarker,
  Vtx, VtxPower, Buzzer, OsdMessage, OsdProfile, GpsRate, Servo,
};

struct Condition { Cond type; int32_t a = 0, b = 0; };  // e.g. Pin: a=input, b=1 high
struct Action { Act type; int32_t a = 0, b = 0, c = 0; uint32_t color = 0; char text[25] = ""; };

constexpr uint8_t PROG_MAX = 32, PROG_MAX_COND = 4, PROG_MAX_ACT = 10, PROG_QUEUE = 24;

struct Program {
  bool enabled = false, once = false;
  Ev event = Ev::Boot;
  int32_t ep[3] = {0, 0, 0};   // event params (input id, altitude, seconds, ...)
  uint8_t phaseMask = 0;       // 0 = any phase
  int8_t armed = 0;            // 0 any, 1 armed, -1 disarmed
  Condition cond[PROG_MAX_COND];
  uint8_t nCond = 0;
  uint32_t delayMs = 0;
  Action act[PROG_MAX_ACT];
  uint8_t nAct = 0;
};

class Programmer {
 public:
  using ActionFn = void (*)(const Action&);
  void begin(Program* programs, uint8_t n, ActionFn run) { progs_ = programs; n_ = n; run_ = run; }
  void resetOnArm();                                   // clears "once"
  void emit(Ev e, int32_t p0, uint32_t nowMs, const SystemView& s);
  void tick(uint32_t nowMs, const SystemView& s);      // level events, timers, queue
  void runNow(uint8_t index, uint32_t nowMs);          // "Run now" from the configurator

 private:
  bool holds(const Program& p, const SystemView& s) const;
  bool check(const Condition& c, const SystemView& s) const;
  void fire(uint8_t i, uint32_t nowMs, const SystemView& s);
  void schedule(uint8_t i, uint32_t at);

  struct Pending { bool used; uint8_t prog, from, to; uint32_t at; };
  Program* progs_ = nullptr;
  uint8_t n_ = 0;
  ActionFn run_ = nullptr;
  uint32_t onceMask_ = 0;
  bool level_[PROG_MAX] = {};
  bool levelInit_[PROG_MAX] = {};
  uint32_t lastEvery_[PROG_MAX] = {};
  Pending q_[PROG_QUEUE] = {};
};
