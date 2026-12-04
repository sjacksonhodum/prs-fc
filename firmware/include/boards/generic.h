// Generic builds: one firmware per MCU, with the board's pins read at boot
// from the board config (src/boardcfg.cpp) that the configurator writes. See
// docs/CUSTOM_TARGETS.md.
#pragma once
#include <Arduino.h>

#define BOARD_GENERIC 1

#if defined(STM32F405xx)
#define BOARD_ID        "GENERIC_F405"
#define BOARD_MCU       "STM32F405"
#define BOOTLOADER_ADDR 0x1FFF0000
#define SETTINGS_ADDR   0x080E0000         // sector 11, 128 KB
#define SETTINGS_SECTOR (128 * 1024)
#define SETTINGS_SECTOR_NUM 11
#elif defined(STM32F411xE)
#define BOARD_ID        "GENERIC_F411"
#define BOARD_MCU       "STM32F411"
#define BOOTLOADER_ADDR 0x1FFF0000
#define SETTINGS_ADDR   0x08060000         // sector 7, 128 KB
#define SETTINGS_SECTOR (128 * 1024)
#define SETTINGS_SECTOR_NUM 7
#elif defined(STM32F722xx)
#define BOARD_ID        "GENERIC_F722"
#define BOARD_MCU       "STM32F722"
#define BOOTLOADER_ADDR 0x1FF00000
#define SETTINGS_ADDR   0x08060000         // sector 7, 128 KB
#define SETTINGS_SECTOR (128 * 1024)
#define SETTINGS_SECTOR_NUM 7
#elif defined(STM32F745xx)
#define BOARD_ID        "GENERIC_F745"
#define BOARD_MCU       "STM32F745"
#define BOOTLOADER_ADDR 0x1FF00000
#define SETTINGS_ADDR   0x080C0000         // sector 7, 256 KB
#define SETTINGS_SECTOR (256 * 1024)
#define SETTINGS_SECTOR_NUM 7
#elif defined(STM32H743xx)
#define BOARD_ID        "GENERIC_H743"
#define BOARD_MCU       "STM32H743"
#define BOOTLOADER_ADDR 0x1FF09800
#define SETTINGS_ADDR   0x081E0000         // bank 2, sector 7, 128 KB
#define SETTINGS_SECTOR (128 * 1024)
#define SETTINGS_SECTOR_NUM 7
#define SETTINGS_BANK2  1
#else
#error "Generic build for an MCU without settings in include/boards/generic.h"
#endif

#define BOARD_LABEL     "Generic " BOARD_MCU
