// DJI O4 / O3 / Vista / Walksnail / HDZero OSD over MSP on OSD_UART (default T2/R2).
//  * MSP DisplayPort (canvas) for units that support it (O3/O4, WTFOS Vista,
//    Walksnail, HDZero): full custom rocket OSD.
//  * Legacy MSP replies (status/GPS/altitude/battery/name) so a STOCK Caddx
//    Vista still shows coordinates + voltage in its built-in widgets.
//  * Reports ARMED so the air unit can auto-start recording.
#pragma once
#include <Arduino.h>
namespace osd {
void begin();
void poll();
bool linked();          // air unit has polled us recently
void report(Print& out);   // console "osd": link diagnostics
void command(const char* arg, Print& out);   // console "osd ...": diagnostics + runtime tweaks

// Settings saved on the FC (configurator OSD tab: mode, analog system, units).
// Analog = the onboard AT7456E overlay (osd_analog.h); the DJI/MSP path runs
// in both modes, so a digital air unit keeps working either way.
bool analogMode();
uint8_t analogSystem();             // 0 auto, 1 PAL, 2 NTSC
bool metric();
bool analogPresent();
bool applyJson(const char* osdSectionJson);
bool save();
bool writeFontChar(uint8_t code, const uint8_t* data54);
}
