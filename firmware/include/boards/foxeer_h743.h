// Foxeer H743 (4-8S) pin map.
// Sources (cross-checked):
//   * Betaflight unified target FOXE-FOXEERH743.config
//   * ArduPilot hwdef  libraries/AP_HAL_ChibiOS/hwdef/FoxeerH743v1/hwdef.dat
#pragma once
#include <Arduino.h>

#define BOARD_ID        "FOXEER_H743"      // must match BOARD_TARGETS in web/src/shared/constants.js
#define BOARD_LABEL     "Foxeer H743"
#define BOARD_MCU       "STM32H743VIT6"

// MCU specifics
#define BOOTLOADER_ADDR 0x1FF09800         // ROM USB DFU bootloader (ST AN2606)
#define SETTINGS_ADDR   0x081E0000         // last 128 KB flash sector (bank 2, sector 7)
#define SETTINGS_SECTOR (128 * 1024)

// IMU (MPU6000 / MPU6500 / ICM42688P, autodetected) on SPI2
#define IMU_SPI_MOSI   PB15
#define IMU_SPI_MISO   PB14
#define IMU_SPI_SCK    PB13
#define IMU_CS         PB12
#define IMU_EXTI       PD0      // not used (polled)

// Barometer DPS310 on I2C1
#define BARO_SDA       PB9
#define BARO_SCL       PB8

// Blackbox flash W25Q128 (16 MB) on SPI3
#define FLASH_SPI_MOSI PC12
#define FLASH_SPI_MISO PC11
#define FLASH_SPI_SCK  PC10
#define FLASH_CS       PA15

// UARTs the link radio, the air unit's MSP and SmartAudio can use (picked at
// runtime from the settings; GPS is fixed on T6/R6).
struct BoardUart { uint8_t id; PinName rx, tx; const char* pads; };
static const BoardUart BOARD_UARTS[] = {
  {1, PA_10_ALT1, PA_9_ALT1, "T1/R1 (USART1 PA9/PA10)"},   // ALT1 = USART1 (plain PA_10 is LPUART1)
  {2, PA_3, PA_2, "T2/R2 (USART2 PA2/PA3)"},
  {3, PB_11, PB_10, "T3/R3 (USART3 PB10/PB11)"},
  {7, PE_7, PE_8, "T7/R7 = DJI plug (UART7 PE8/PE7)"},
};
inline const BoardUart* boardUart(uint8_t id) {
  for (const auto& u : BOARD_UARTS) if (u.id == id) return &u;
  return nullptr;
}
#define GPS_RX_PIN     PC7
#define GPS_TX_PIN     PC6

// Analog (PCx_C pads are the analog-only ADC3 inputs)
#define VBAT_ADC_PIN   PC3_C
#define CURR_ADC_PIN   PC2_C

// Outputs
#define BEEPER_PIN     PD2      // active HIGH (Betaflight beeper_inversion = ON)
#define LED_PIN        PC13     // status LED (active LOW)
