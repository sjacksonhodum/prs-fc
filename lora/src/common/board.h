// Heltec WiFi LoRa 32 V3 (ESP32-S3 + SX1262 + 0.96" SSD1306 OLED).
#pragma once
#include <Arduino.h>

// SX1262
#define PIN_LORA_NSS   8
#define PIN_LORA_SCK   9
#define PIN_LORA_MOSI  10
#define PIN_LORA_MISO  11
#define PIN_LORA_RST   12
#define PIN_LORA_BUSY  13
#define PIN_LORA_DIO1  14
#define LORA_TCXO_V    1.8f

// OLED (powered from Vext, which is switched on by pulling GPIO36 LOW)
#define PIN_OLED_SDA   17
#define PIN_OLED_SCL   18
#define PIN_OLED_RST   21
#define PIN_VEXT       36

#define PIN_LED        35      // white LED, active high
#define PIN_BUTTON     0       // PRG button, active low

// Rocket unit: UART to the flight controller. Recommended: header pins 6 and 7
//   Heltec 7 (TX) -> FC R<n>     Heltec 6 (RX) <- FC T<n>     5V and GND from the FC
// The pins labelled TX/RX (UART0, also the USB chip) work too: the rocket
// radio runs that port at LINK_BAUD and listens to both. Wired that way, the
// Heltec's USB can't flash while the FC is connected: update through the FC.
#define PIN_FC_RX      6
#define PIN_FC_TX      7

#define USB_BAUD       460800  // ground radio USB serial (rocket radio: LINK_BAUD)
#define LINK_BAUD      230400  // FC link (firmware/include/config.h LORA_BAUD)
