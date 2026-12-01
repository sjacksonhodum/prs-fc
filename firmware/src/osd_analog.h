// Analog OSD: the Foxeer H743's AT7456E (MAX7456-compatible) character
// overlay on SPI1 (SCK PA5, MISO PA6, MOSI PA7, CS PA4; from the board's own
// Betaflight config). Camera video goes in on the CAM pad and comes out with
// the overlay on the VTX pad.
//
// Characters are ASCII (upper case), which matches the Betaflight font that
// Betaflight-shipped boards carry in the chip. If text looks like garbage,
// upload a font from the configurator's OSD tab (MSP OSD_FONT_WRITE).
#pragma once
#include <Arduino.h>

class OsdCanvas;

namespace osd_analog {
bool begin(uint8_t system);         // 0 auto, 1 PAL, 2 NTSC. false = no chip answered
bool present();
bool pal();                         // current standard
int rows();                         // 16 PAL, 13 NTSC
constexpr int COLS = 30;
// Writes the characters that changed since the last call. Also re-checks the
// camera's video standard about once a second and adapts.
void update(const OsdCanvas& c);
bool signal();                      // camera video detected
void setEnabled(bool on);
// Font upload: one character (54 bytes, MAX7456 format) into the chip's NVM.
bool writeChar(uint8_t code, const uint8_t* data54);
void report(Print& out);
}
