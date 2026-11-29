#include <string.h>
#include <initializer_list>
#include "prs_config.h"
#include "prs_pins.h"
#include "logic/programmer.h"
#include "io/leds.h"

// Matches makeDefaults() in web/src/shared/defaults.js.
void prsDefaultIoConfig(IoConfig& c) {
  c = IoConfig();
  // Output 1: "Fan", disabled until a pad is chosen.
  c.outputs[0].enabled = false;
  // Input 1: camera / DVR status LED on motor pad M3.
  c.inputs[0].enabled = true;
  strncpy(c.inputs[0].pin, PRS_PADS[2].pin, sizeof(c.inputs[0].pin) - 1);
  c.inputs[0].pull = Pull::Down;
  c.inputs[0].stretchMs = 40;
  // DVR trigger on M4, off by default.
  strncpy(c.dvr.pin, PRS_PADS[3].pin, sizeof(c.dvr.pin) - 1);
  // NeoPixels: four status LEDs on the LED pad (v1 layout). Off by default on
  // the Foxeer H743: the bit-banged NeoPixel driver masks interrupts while it
  // shifts data out, and at 420 kbaud that drops bytes from the ELRS receiver.
  c.leds.enabled = false;
  c.leds.pixels[0].role = LedRole::Gps;
  c.leds.pixels[1].role = LedRole::Logging;
  c.leds.pixels[2].role = LedRole::Pyro;
  c.leds.pixels[3].role = LedRole::Heartbeat;
}

// Default programs: mirror defaultPrograms() in web/src/shared/defaults.js.
// Behaviours like "record when armed" and "DVR follows recording" live here,
// not in fixed code, so the user can switch them off or change them.
uint8_t prsDefaultPrograms(Program* p, uint8_t max) {
  uint8_t n = 0;
  auto add = [&](Ev ev, std::initializer_list<Action> acts, uint32_t delayMs = 0, bool once = false, uint8_t phaseMask = 0) -> Program* {
    if (n >= max) return nullptr;
    Program& g = p[n++];
    g = Program();
    g.enabled = true;
    g.event = ev;
    g.delayMs = delayMs;
    g.once = once;
    g.phaseMask = phaseMask;
    for (const Action& a : acts) if (g.nAct < PROG_MAX_ACT) g.act[g.nAct++] = a;
    return &g;
  };
  auto sw = [&](Ev ev, int ch, Action a) { if (Program* g = add(ev, {a})) { g->ep[0] = ch; g->ep[1] = 1700; g->ep[2] = 2100; } };
  const uint32_t RED = 0xFF0000, WHITE = 0xFFFFFF, AMBER = 0xFF7800;

  // Recording
  add(Ev::Arm, {{Act::Record, 1}});
  add(Ev::Disarm, {{Act::Record, 0}});
  add(Ev::Landed, {{Act::Record, 0}}, 30000, true);
  add(Ev::RecordStop, {{Act::Rail, 1, 1}}, 5000);                       // camera rail idle
  add(Ev::RecordTimeout, {{Act::OsdMessage, 5, 0, 0, 0, "REC TIMEOUT"}, {Act::Rail, 2, 1}});
  // DVR
  add(Ev::RecordStart, {{Act::Dvr, 1}});
  add(Ev::RecordStop, {{Act::Dvr, 0}});
  // Switches
  sw(Ev::Aux, 6, {Act::Record, 1});
  sw(Ev::AuxOff, 6, {Act::Record, 0});
  sw(Ev::Aux, 7, {Act::SystemIdle});
  sw(Ev::AuxOff, 7, {Act::SystemWake});
  sw(Ev::Aux, 8, {Act::Buzzer, 1});                                     // 1 = beacon
  sw(Ev::AuxOff, 8, {Act::Buzzer, 0});
  // Power
  add(Ev::Arm, {{Act::SystemWake}, {Act::RailAll, 2}, {Act::Vtx, 1}});   // vtx 1 = run
  add(Ev::Boot, {{Act::Vtx, 0}});                                       // vtx 0 = pit
  if (Program* g = add(Ev::VbatBelow, {{Act::SystemIdle}, {Act::GpsRate, 1}, {Act::Led, 0, (int32_t)LedEffect::Blink, 0, AMBER}}, 3000, true,
                       (1u << PH_SAFE) | (1u << PH_PAD) | (1u << PH_LANDED))) g->ep[0] = 138;  // 13.8 V = 4S x 3.45 V (CELL_LOW_V)
  // Recovery
  add(Ev::Landed, {{Act::Vtx, 0}, {Act::Rail, 4, 2}, {Act::Buzzer, 1}}, 20000, true);
  // Beeper
  add(Ev::Arm, {{Act::Buzzer, 2}, {Act::Wait, 300}, {Act::Buzzer, 0}}); // 2 = short
  // LEDs
  add(Ev::Arm, {{Act::Led, 0, (int32_t)LedEffect::Blink, 0, RED}});
  add(Ev::Launch, {{Act::Led, 0, (int32_t)LedEffect::Auto}});
  add(Ev::Disarm, {{Act::Led, 0, (int32_t)LedEffect::Auto}});
  add(Ev::Landed, {{Act::Led, 0, (int32_t)LedEffect::Strobe, 0, WHITE}});
  return n;
}
