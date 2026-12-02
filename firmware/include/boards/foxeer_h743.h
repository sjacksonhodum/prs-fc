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

// UARTs (board pad labels in brackets)
//  [T1/R1]  USART1 -> ExpressLRS receiver (CRSF)  (or [T3/R3] USART3, see RX_UART)
//  [T6/R6]  USART6 -> GPS
//  [T7/R7]  UART7  -> DJI O4 / Vista / Walksnail / HDZero (MSP DisplayPort)
// Receiver and OSD UARTs are selectable in config.h (RX_UART / OSD_UART):
//   1 = pads T1/R1 (USART1 PA9/PA10)
//   2 = pads T2/R2 (USART2 PA2/PA3)
//   3 = pads T3/R3 (USART3 PB10/PB11) - not broken out on every board revision
//   7 = DJI plug / T7/R7 (UART7 PE8/PE7)
#include "config.h"
#if RX_UART == 7
#define CRSF_RX_PIN    PE7
#define CRSF_TX_PIN    PE8
#define CRSF_PAD_NAMES "T7/R7 = DJI plug (UART7 PE8/PE7)"
#elif RX_UART == 3
#define CRSF_RX_PIN    PB11
#define CRSF_TX_PIN    PB10
#define CRSF_PAD_NAMES "T3/R3 (USART3 PB10/PB11)"
#elif RX_UART == 2
#define CRSF_RX_PIN    PA3
#define CRSF_TX_PIN    PA2
#define CRSF_PAD_NAMES "T2/R2 (USART2 PA2/PA3)"
#else
#define CRSF_RX_PIN    PA_10_ALT1   // ALT1 = USART1 (plain PA_10 would select LPUART1)
#define CRSF_TX_PIN    PA_9_ALT1
#define CRSF_PAD_NAMES "T1/R1 (USART1 PA9/PA10)"
#endif
#define GPS_RX_PIN     PC7
#define GPS_TX_PIN     PC6
#if OSD_UART == 2
#define OSD_RX_PIN     PA3
#define OSD_TX_PIN     PA2
#define OSD_PAD_NAMES  "T2/R2 (USART2)"
#elif OSD_UART == 1
#define OSD_RX_PIN     PA_10_ALT1
#define OSD_TX_PIN     PA_9_ALT1
#define OSD_PAD_NAMES  "T1/R1 (USART1)"
#else
#define OSD_RX_PIN     PE7
#define OSD_TX_PIN     PE8
#define OSD_PAD_NAMES  "DJI plug T7/R7 (UART7)"
#endif
#if OSD_UART == RX_UART
#error "RX_UART and OSD_UART must be different ports"
#endif

// Analog (PCx_C pads are the analog-only ADC3 inputs)
#define VBAT_ADC_PIN   PC3_C
#define CURR_ADC_PIN   PC2_C

// Outputs
#define BEEPER_PIN     PD2      // active HIGH (Betaflight beeper_inversion = ON)
#define LED_PIN        PC13     // status LED (active LOW)
