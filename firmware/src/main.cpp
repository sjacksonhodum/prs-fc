// PRS-FC firmware: I/O core.
//
// What is real here: motor-pad GPIO, edge-captured inputs, the DVR trigger
// state machine, the NeoPixel engine, the Programmer and the fast OSD element.
// What is stubbed: flight logic, sensors, MSP and the MAX7456 driver. Those
// come from the existing flight controller code (docs/FIRMWARE_INTEGRATION.md).
// The simulator in web/src/sim/fc-sim.js is the behavioural reference.
#include <Arduino.h>
#include "prs_config.h"
#include "prs_state.h"
#include "io/gpio_out.h"
#include "io/gpio_in.h"
#include "io/dvr.h"
#include "io/leds.h"
#include "logic/programmer.h"
#include "osd/osd_fast.h"

uint8_t prsDefaultPrograms(Program* p, uint8_t max);

static IoConfig g_cfg;
static SystemView g_sys;
static DvrTrigger g_dvr;
static Programmer g_prog;
static Program g_programs[PROG_MAX];
static bool g_recording = false;

// ---- OSD output (replace with the MAX7456 / DisplayPort driver) ---------------
struct SerialOsdWriter : OsdWriter {
  void write(uint8_t x, uint8_t y, const uint8_t* codes, uint8_t len) override {
    Serial.printf("[osd %u,%u] ", x, y);
    for (uint8_t i = 0; i < len; i++) Serial.write(codes[i] >= 0x20 ? codes[i] : '*');
    Serial.println();
  }
} g_osdOut;

// ---- recording (the DVR follows through the default programs) -----------------
static void startRecording(uint32_t now) {
  if (g_recording) return;
  g_recording = true;
  g_prog.emit(Ev::RecordStart, 0, now, g_sys);
}

static void stopRecording(uint32_t now) {
  if (!g_recording) return;
  g_recording = false;
  g_prog.emit(Ev::RecordStop, 0, now, g_sys);
}

static void onDvrEdge(bool started) {
  g_prog.emit(started ? Ev::DvrStart : Ev::DvrStop, 0, millis(), g_sys);
}

static int readInput(uint8_t id) { return gpio_in::shown(id, millis()) ? 1 : 0; }

// ---- Programmer actions ----------------------------------------------------------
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
      if (a.a) startRecording(now); else stopRecording(now);
      break;
    default:
      // rails, VTX, buzzer, OSD message/profile, servos, logging: hooks into
      // the flight controller code being ported.
      break;
  }
}

void setup() {
  Serial.begin(115200);
  prsDefaultIoConfig(g_cfg);
  gpio_out::begin(g_cfg.outputs, PRS_MAX_IO);
  gpio_in::begin(g_cfg.inputs, PRS_MAX_IO);
  g_dvr.begin(g_cfg.dvr, onDvrEdge, readInput);
  leds::begin(g_cfg.leds);
  g_prog.begin(g_programs, PROG_MAX, runAction);

  prsDefaultPrograms(g_programs, PROG_MAX);  // same set as the configurator's defaults
  g_prog.emit(Ev::Boot, 0, millis(), g_sys);
}

void loop() {
  static uint32_t lastLeds = 0;
  const uint32_t now = millis();

  // inputs -> program events
  for (uint8_t id = 1; id <= PRS_MAX_IO; id++) {
    int8_t e = gpio_in::takeEdge(id, now);
    if (e) g_prog.emit(e > 0 ? Ev::PinHigh : Ev::PinLow, id, now, g_sys);
  }

  // system snapshot for LEDs and conditions (flight values come from the FC code)
  g_sys.recording = g_recording;
  g_sys.inputs = gpio_in::mask(now);
  g_sys.dvr = g_dvr.believed();

  gpio_out::service(now);
  g_dvr.service(now, g_recording);
  g_prog.tick(now, g_sys);

  // DEBUGLEDINPUT: redraw on change, every frame (here: every loop pass)
  osd_fast::frame(g_cfg.debugInput, gpio_in::shown(g_cfg.debugInput.input, now), g_osdOut);

  if (now - lastLeds >= 33) {  // ~30 Hz
    lastLeds = now;
    leds::update(g_sys, now);
  }

  // Bench hook: 'r' toggles recording over USB serial.
  if (Serial.available() && Serial.read() == 'r') g_recording ? stopRecording(now) : startRecording(now);
}
