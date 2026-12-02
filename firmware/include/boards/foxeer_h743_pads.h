// Foxeer H743 pad table for the I/O core (motor pads as GPIO, LED pad).
// Mirrors BOARD_TARGETS.FOXEER_H743 in web/src/shared/constants.js.
//
// Source: Betaflight FOXEERH743 target (motor/timer resources). Sensor, UART,
// beeper and LED pins are in foxeer_h743.h.
//
//   M1 PB4  TIM3 CH1    M5 PD12 TIM4 CH1
//   M2 PB5  TIM3 CH2    M6 PD13 TIM4 CH2
//   M3 PB0  TIM3 CH3    M7 PC8  TIM8 CH3
//   M4 PB1  TIM3 CH4    M8 PC9  TIM8 CH4
//   LED PA8 TIM1 CH1 (LED-strip pad)
#pragma once

static const PadDef PRS_PADS[] = {
  {"M1", "PB4", true},  {"M2", "PB5", true},  {"M3", "PB0", true}, {"M4", "PB1", true},
  {"M5", "PD12", true}, {"M6", "PD13", true}, {"M7", "PC8", true}, {"M8", "PC9", true},
  {"LED", "PA8", true},
};
static constexpr uint8_t PRS_PAD_COUNT = sizeof(PRS_PADS) / sizeof(PRS_PADS[0]);

// Pins the I/O core must never touch: they belong to the flight core (board.h).
// prsPin() refuses them so a bad config can't take over a sensor bus or UART.
static const char* const PRS_RESERVED[] = {
  "PB12", "PB13", "PB14", "PB15",          // IMU SPI2
  "PB8", "PB9",                            // baro I2C1
  "PA15", "PC10", "PC11", "PC12",          // flash SPI3
  "PA9", "PA10", "PA2", "PA3",             // UART1 / UART2 (receiver / OSD options)
  "PB10", "PB11", "PE7", "PE8",            // UART3 / UART7
  "PC6", "PC7",                            // GPS UART6
  "PA11", "PA12",                          // USB
  "PD2", "PC13", "PC2", "PC3",             // beeper, status LED, ADC
  "PB0", "PB1", "PB4", "PB5", "PE0",       // power board on the ESC connector (src/pdb.h); PB0 = its PYRO
  "PA4", "PA5", "PA6", "PA7",              // analog OSD chip on SPI1 (src/osd_analog.h)
};
