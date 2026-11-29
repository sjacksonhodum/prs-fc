// Radio settings, stored in flash (NVS). Both radios must use the same values.
// Set them from the web flasher ("LoRa radio settings") or over USB serial:
//   CFG?                                        print the current settings
//   CFG f=915.000 sf=8 bw=500 cr=5 p=22 net=1    change + save (any subset)
//   CFG defaults                                 back to the defaults
#pragma once
#include <Arduino.h>

struct Settings {
    float freqMHz = 915.0f;
    uint8_t sf = 8;          // spreading factor 5..12
    float bwKHz = 500.0f;    // 62.5 / 125 / 250 / 500
    uint8_t cr = 5;          // coding rate 4/5..4/8
    int8_t powerDbm = 22;    // SX1262: -9..22
    uint8_t net = 1;         // network id: radios with a different id ignore each other
};

extern Settings S;

#ifndef PRS_LORA_FW
#define PRS_LORA_FW "dev"
#endif
#if defined(PRS_ROLE_ROCKET)
#define PRS_ROLE "rocket"
#else
#define PRS_ROLE "ground"
#endif

void settingsLoad();
void settingsSave();
void settingsPrint(Print& out);   // "# CFG f=... role=... fw=..."
// Handles "CFG..." lines. Returns true if the line was a CFG command.
// `changed` is set when the radio needs re-initialising.
bool settingsCommand(const char* line, Print& out, bool& changed);
