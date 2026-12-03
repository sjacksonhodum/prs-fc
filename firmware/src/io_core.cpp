// I/O core: flight events feed the Programmer, and its actions drive the
// beeper, the logger and the DVR.
#include "io_core.h"
#include "prs_config.h"
#include "io/gpio_out.h"
#include "io/gpio_in.h"
#include "io/dvr.h"
#include "io/leds.h"
#include "json_util.h"
#include "state.h"
#include "beeper.h"
#include "flashlog.h"
#include "logger.h"
#include "msp_host.h"
#include "vtx.h"

uint8_t prsDefaultPrograms(Program* p, uint8_t max);

static IoConfig g_cfg;
static SystemView g_sys;
static DvrTrigger g_dvr;
static Programmer g_prog;
static Program g_programs[PROG_MAX];
static bool g_recording = false;
static uint32_t g_recStartMs = 0;
static bool g_wasArmed = false, g_wasLink = false;
static void (*g_onRec)(bool) = nullptr;

static void onDvrEdge(bool started) { g_prog.emit(started ? Ev::DvrStart : Ev::DvrStop, 0, millis(), g_sys); }
static int readInput(uint8_t id) { return gpio_in::shown(id, millis()) ? 1 : 0; }

static void runAction(const Action& a) {
  const uint32_t now = millis();
  switch (a.type) {
    case Act::Dvr:  // a: 0 stop, 1 start, 2 toggle
      if (a.a == 2) g_dvr.toggle(now); else g_dvr.request(a.a == 1, now);
      break;
    case Act::Gpio:  // a: output id, b: 0 off 1 on 2 toggle 3 pulse
      if (a.b == 3) gpio_out::pulse(a.a, now);
      else if (a.b == 2) gpio_out::toggle(a.a);
      else gpio_out::set(a.a, a.b == 1);
      break;
    case Act::Led:  // a: target (0 = all), b: effect, c: duration ms
      leds::setEffect(a.a, (LedEffect)a.b, a.color, a.c, now);
      break;
    case Act::Record:
      io::setRecording(a.a != 0);
      break;
    case Act::Vtx:  // a: 0 pit, 1 run
      vtx::setPit(a.a == 0);
      break;
    case Act::VtxPower:  // a: power table index
      vtx::setPowerIndex((uint8_t)a.a);
      break;
    case Act::Buzzer:  // a: 0 off, 1 beacon (recovery buzzer), 2 short
      if (a.a == 1) R.findMe = true;
      else if (a.a == 2) beeper::chirp(1, 80, 80);
      else R.findMe = false;
      break;
    case Act::Log:
      R.forceLog = a.a != 0;
      break;
    case Act::LogMarker:
      postEvent(proto::EV_INFO, proto::SEV_INFO, 0, "MARK %s", a.text);
      break;
    default:
      // Power rails, VTX, OSD message/profile, servos and GPS rate have no
      // hardware path on this board yet.
      break;
  }
}

namespace io {

void begin() {
  prsDefaultIoConfig(g_cfg);
  gpio_out::begin(g_cfg.outputs, PRS_MAX_IO);
  gpio_in::begin(g_cfg.inputs, PRS_MAX_IO);
  g_dvr.begin(g_cfg.dvr, onDvrEdge, readInput);
  leds::begin(g_cfg.leds);
  g_prog.begin(g_programs, PROG_MAX, runAction);
  prsDefaultPrograms(g_programs, PROG_MAX);  // same set as the configurator's defaults
  g_prog.emit(Ev::Boot, 0, millis(), g_sys);
}

void emit(Ev e, int32_t p0) { g_prog.emit(e, p0, millis(), g_sys); }

bool recording() { return g_recording; }
uint32_t recElapsedMs() { return g_recording ? millis() - g_recStartMs : 0; }

void setRecording(bool on) {
  if (on == g_recording) return;
  g_recording = on;
  g_recStartMs = millis();
  g_sys.recording = on;
  if (g_onRec) g_onRec(on);
  emit(on ? Ev::RecordStart : Ev::RecordStop);
}

void onRecordingChange(void (*fn)(bool)) { g_onRec = fn; }

uint8_t inputMask() { return g_sys.inputs; }
uint8_t outputMask() { return gpio_out::mask(); }
uint8_t dvrBits() { return g_dvr.bits(); }
uint32_t inputEdges(uint8_t id) { return gpio_in::edges(id); }
const SystemView& view() { return g_sys; }

void poll(uint32_t now) {
  static uint32_t lastLeds = 0;

  // system snapshot for LEDs and Programmer conditions
  const FlightComputer& fc = R.fc;
  bool link = R.link.lastFrameMs && now - R.link.lastFrameMs < 1500;
  g_sys.phase = msphost::phase();
  g_sys.armed = R.armed;
  g_sys.recording = g_recording;
  g_sys.logging = logger::active();
  g_sys.flashOk = R.flashOk && !flashlog::full();
  g_sys.gpsFix = R.gps.fix;
  g_sys.gpsSearching = R.gps.present && !R.gps.fix;
  g_sys.imuOk = R.imuOk;
  g_sys.baroOk = R.baroOk;
  g_sys.linkUp = link;
  g_sys.lowBattery = R.power.low;
  g_sys.vbat = R.power.vbat;
  g_sys.vbatFrac = R.power.cells ? constrain((R.power.vbat / R.power.cells - 3.3f) / 0.9f, 0.0f, 1.0f) : 1.0f;
  g_sys.alt = fc.altM();
  g_sys.inputs = gpio_in::mask(now);
  g_sys.dvr = g_dvr.believed();
  for (int i = 0; i < 16; i++) g_sys.ch[i] = R.link.rc[i];

  // arm / link edges (flight-phase events come from main.cpp)
  if (R.armed != g_wasArmed) {
    if (R.armed) g_prog.resetOnArm();
    emit(R.armed ? Ev::Arm : Ev::Disarm);
    g_wasArmed = R.armed;
  }
  if (link != g_wasLink) {
    if (R.link.lastFrameMs) emit(link ? Ev::RxRestored : Ev::RxLost);
    g_wasLink = link;
  }

  // inputs -> program events
  for (uint8_t id = 1; id <= PRS_MAX_IO; id++) {
    int8_t e = gpio_in::takeEdge(id, now);
    if (e) g_prog.emit(e > 0 ? Ev::PinHigh : Ev::PinLow, id, now, g_sys);
  }

  gpio_out::service(now);
  g_dvr.service(now, g_recording);
  g_prog.tick(now, g_sys);

  if (g_cfg.leds.enabled && now - lastLeds >= 33) {  // ~30 Hz
    lastLeds = now;
    leds::update(g_sys, now);
  }
}

bool command(const char* cmd, const char* js, bool& ok, char* msg, size_t cap) {
  const uint32_t now = millis();
  char st[16] = "";
  long id = 0;
  ok = true;
  if (!strcmp(cmd, "record")) {
    jsonStr(js, "state", st, sizeof st);
    setRecording(!strcmp(st, "start"));
    snprintf(msg, cap, "Recording %s", g_recording ? "started" : "stopped");
  } else if (!strcmp(cmd, "gpio")) {
    jsonNum(js, "id", id);
    jsonStr(js, "state", st, sizeof st);
    if (id < 1 || id > PRS_MAX_IO || !g_cfg.outputs[id - 1].enabled) { ok = false; snprintf(msg, cap, "Output %ld is not enabled", id); return true; }
    if (!strcmp(st, "pulse")) gpio_out::pulse(id, now);
    else if (!strcmp(st, "toggle")) gpio_out::toggle(id);
    else gpio_out::set(id, !strcmp(st, "on"));
    snprintf(msg, cap, "Output %ld %s", id, st);
  } else if (!strcmp(cmd, "dvr")) {
    jsonStr(js, "state", st, sizeof st);
    if (!g_cfg.dvr.enabled) { ok = false; snprintf(msg, cap, "DVR trigger is disabled"); return true; }
    if (!strcmp(st, "toggle")) g_dvr.toggle(now);
    else if (!strcmp(st, "assume_on")) g_dvr.assume(true);
    else if (!strcmp(st, "assume_off")) g_dvr.assume(false);
    else g_dvr.request(!strcmp(st, "start"), now);
    snprintf(msg, cap, "DVR %s", st);
  } else if (!strcmp(cmd, "led")) {
    if (!g_cfg.leds.enabled) { ok = false; snprintf(msg, cap, "LED strip is disabled in this build (see config_defaults.cpp)"); return true; }
    char eff[12] = "auto", target[6] = "all", color[10] = "#ffffff";
    long secs = 0;
    jsonStr(js, "effect", eff, sizeof eff);
    jsonStr(js, "target", target, sizeof target);
    jsonStr(js, "color", color, sizeof color);
    jsonNum(js, "seconds", secs);
    static const char* const NAMES[] = {"auto", "solid", "blink", "breathe", "strobe", "rainbow", "chase", "off"};
    uint8_t e = 0;
    for (uint8_t i = 0; i < 8; i++) if (!strcmp(eff, NAMES[i])) e = i;
    uint8_t t = strcmp(target, "all") ? (uint8_t)atoi(target) : 0;
    uint32_t rgb = strtoul(color[0] == '#' ? color + 1 : color, nullptr, 16);
    if (e == 0) leds::clearEffects(t);
    else leds::setEffect(t, (LedEffect)e, rgb, secs * 1000, now);
    snprintf(msg, cap, "LEDs %s", eff);
  } else {
    return false;
  }
  return true;
}

}  // namespace io
