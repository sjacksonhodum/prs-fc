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
#define SETTINGS_SECTOR_NUM 7
#define SETTINGS_BANK2  1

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

// Defaults for the runtime board config (src/boardcfg.cpp).
// UARTs the radio, air unit and SmartAudio can use (id, RX pin, TX pin); the
// GPS is fixed on T6/R6. USART1 sits on PA9/PA10 via ALT1 (plain PA10 is LPUART1).
#define BOARD_DEFAULT_UARTS {{1, "PA10", "PA9"}, {2, "PA3", "PA2"}, {3, "PB11", "PB10"}, {7, "PE7", "PE8"}, {6, "PC7", "PC6"}}
#define BOARD_DEFAULT_GPS_UART 6
// Motor and LED-strip pads the I/O core may use (from the Betaflight FOXEERH743 target)
#define BOARD_DEFAULT_PADS {{"M1", "PB4"}, {"M2", "PB5"}, {"M3", "PB0"}, {"M4", "PB1"}, {"M5", "PD12"}, {"M6", "PD13"}, {"M7", "PC8"}, {"M8", "PC9"}, {"LED", "PA8"}}
// Pins the I/O core must keep off besides the sensors and UARTs: USB, the
// power board on the ESC connector (src/pdb.h; PB0 is its pyro channel).
#define BOARD_EXTRA_RESERVED {"PA11", "PA12", "PB0", "PB1", "PB4", "PB5", "PE0", "PC2"}
// Analog OSD chip on SPI1
#define OSD_SPI_MOSI   PA7
#define OSD_SPI_MISO   PA6
#define OSD_SPI_SCK    PA5
#define OSD_CS         PA4
#define IMU_ALIGN_DEFAULT 0      // per-chip alignment in imu.cpp
#define VBAT_SCALE_DEFAULT 110

#define GPS_RX_PIN     PC7
#define GPS_TX_PIN     PC6

// Analog (PCx_C pads are the analog-only ADC3 inputs)
#define VBAT_ADC_PIN   PC3_C
#define CURR_ADC_PIN   PC2_C

// Outputs
#define BEEPER_PIN     PD2      // active HIGH (Betaflight beeper_inversion = ON)
#define LED_PIN        PC13     // status LED (active LOW)
