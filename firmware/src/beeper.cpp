#include "beeper.h"
#include "prs_board.h"
#include "state.h"

using proto::FlightState;

// One-shot sequence player
static uint8_t s_left = 0;
static uint16_t s_on = 0, s_off = 0;
static bool s_phaseOn = false;
static uint32_t s_phaseMs = 0;
static uint32_t s_lastPatternMs = 0;

#include "boardcfg.h"

static uint32_t s_beeper = NC, s_led = NC;
static bool s_beepInv = false, s_ledInv = true;
static void out(bool on) { if (s_beeper != (uint32_t)NC) digitalWrite(s_beeper, (on != s_beepInv) ? HIGH : LOW); }
static void ledOut(bool on) { if (s_led != (uint32_t)NC) digitalWrite(s_led, (on != s_ledInv) ? HIGH : LOW); }

namespace beeper {

void begin() {
    const auto& b = boardcfg::get();
    s_beeper = boardcfg::pin(b.beeper);
    s_led = boardcfg::pin(b.led);
    s_beepInv = b.beeperInverted;
    s_ledInv = b.ledInverted;
    if (s_beeper != (uint32_t)NC) pinMode(s_beeper, OUTPUT);
    out(false);
    if (s_led != (uint32_t)NC) pinMode(s_led, OUTPUT);
    ledOut(false);
}

void chirp(uint8_t count, uint16_t onMs, uint16_t offMs) {
    s_left = count;
    s_on = onMs;
    s_off = offMs;
    s_phaseOn = false;
    s_phaseMs = 0;
}

void poll() {
    uint32_t now = millis();
    FlightState st = R.fc.state();

    // ---- background patterns (only when no one-shot is playing)
    if (s_left == 0) {
        bool sensorsBad = !R.imuOk || !R.baroOk;
        if (R.findMe || st == FlightState::LANDED) {
            // Recovery: loud triple beep every 2 s
            if (now - s_lastPatternMs > 2000) { chirp(3, 250, 150); s_lastPatternMs = now; }
        } else if (st == FlightState::PAD) {
            if (sensorsBad) {
                if (now - s_lastPatternMs > 2000) { chirp(1, 800, 100); s_lastPatternMs = now; }
            } else if (R.armed) {
                // armed: 1 chirp no GPS fix, 2 chirps with fix, every 5 s
                if (now - s_lastPatternMs > 5000) { chirp(R.gps.fix ? 2 : 1, 40, 120); s_lastPatternMs = now; }
            }
        }
    }

    // ---- one-shot player
    if (s_left > 0) {
        uint32_t dur = s_phaseOn ? s_on : s_off;
        if (s_phaseMs == 0 || now - s_phaseMs >= dur) {
            if (s_phaseOn) { s_phaseOn = false; out(false); s_left--; }
            else { s_phaseOn = true; out(true); }
            s_phaseMs = now;
        }
    } else {
        out(false);
    }

    // ---- LED (active low): blink rate shows state, solid = sensor fault
    uint32_t period;
    switch (st) {
    case FlightState::CALIBRATING: period = 100; break;
    case FlightState::PAD: period = R.armed ? 500 : 1000; break;
    case FlightState::BOOST:
    case FlightState::COAST:
    case FlightState::DESCENT: period = 60; break;
    case FlightState::LANDED: period = 2000; break;
    default: period = 250;
    }
    bool led = (!R.imuOk || !R.baroOk) ? true : ((now / period) % 2 == 0);
    ledOut(led);
}

}  // namespace beeper
