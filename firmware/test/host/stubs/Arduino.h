// Minimal Arduino shim for compiling firmware modules on the PC (msp_host test).
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>
#include <string>
#include <algorithm>

using std::min;
using std::max;
template <class T, class L, class H> T constrain(T v, L lo, H hi) { return v < lo ? (T)lo : v > hi ? (T)hi : v; }

// STM32 pins: Arduino pin numbers are the encoded port/pin here, so the
// board config's conversions are identities.
enum PinName : uint32_t { PIN_NAME_PLACEHOLDER = 0 };
#define NC ((uint32_t)0xFFFFFFFF)
enum : uint32_t { PA0 = 0x00, PA1 = 0x01, PA2 = 0x02, PA3 = 0x03, PA4 = 0x04, PA5 = 0x05, PA6 = 0x06, PA7 = 0x07, PA8 = 0x08, PA9 = 0x09, PA10 = 0x0A, PA11 = 0x0B, PA12 = 0x0C, PA13 = 0x0D, PA14 = 0x0E, PA15 = 0x0F, PB0 = 0x10, PB1 = 0x11, PB2 = 0x12, PB3 = 0x13, PB4 = 0x14, PB5 = 0x15, PB6 = 0x16, PB7 = 0x17, PB8 = 0x18, PB9 = 0x19, PB10 = 0x1A, PB11 = 0x1B, PB12 = 0x1C, PB13 = 0x1D, PB14 = 0x1E, PB15 = 0x1F, PC0 = 0x20, PC1 = 0x21, PC2 = 0x22, PC3 = 0x23, PC4 = 0x24, PC5 = 0x25, PC6 = 0x26, PC7 = 0x27, PC8 = 0x28, PC9 = 0x29, PC10 = 0x2A, PC11 = 0x2B, PC12 = 0x2C, PC13 = 0x2D, PC14 = 0x2E, PC15 = 0x2F, PD0 = 0x30, PD1 = 0x31, PD2 = 0x32, PD3 = 0x33, PD4 = 0x34, PD5 = 0x35, PD6 = 0x36, PD7 = 0x37, PD8 = 0x38, PD9 = 0x39, PD10 = 0x3A, PD11 = 0x3B, PD12 = 0x3C, PD13 = 0x3D, PD14 = 0x3E, PD15 = 0x3F, PE0 = 0x40, PE1 = 0x41, PE2 = 0x42, PE3 = 0x43, PE4 = 0x44, PE5 = 0x45, PE6 = 0x46, PE7 = 0x47, PE8 = 0x48, PE9 = 0x49, PE10 = 0x4A, PE11 = 0x4B, PE12 = 0x4C, PE13 = 0x4D, PE14 = 0x4E, PE15 = 0x4F, PC2_C = 0x22, PC3_C = 0x23 };
inline PinName digitalPinToPinName(uint32_t p) { return (PinName)p; }
inline uint32_t pinNametoDigitalPin(PinName p) { return (uint32_t)p; }

uint32_t millis();
uint32_t micros();
inline void delay(uint32_t) {}

class Print {
 public:
  virtual ~Print() {}
  virtual size_t write(uint8_t c) = 0;
  virtual size_t write(const uint8_t* b, size_t n) { for (size_t i = 0; i < n; i++) write(b[i]); return n; }
  size_t print(const char* s) { return write((const uint8_t*)s, strlen(s)); }
  size_t printf(const char* fmt, ...) __attribute__((format(printf, 2, 3))) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    return write((const uint8_t*)buf, n < 0 ? 0 : std::min<size_t>(n, sizeof buf - 1));
  }
};

// USB serial: everything written is captured for the test.
class FakeSerial : public Print {
 public:
  std::string out;
  size_t write(uint8_t c) override { out.push_back((char)c); return 1; }
  // strict: behave like the USB CDC core with a full queue: anything beyond
  // `room` in one call is dropped (the host drains between calls).
  bool strict = false;
  size_t write(const uint8_t* b, size_t n) override {
    if (strict && n > (size_t)room) n = room;
    for (size_t i = 0; i < n; i++) out.push_back((char)b[i]);
    return n;
  }
  void flush() {}
  int room = 127;                      // stm32duino default CDC queue (2 x 64 B) minus one
  int availableForWrite() { return room; }
  int available() { return 0; }
  int read() { return -1; }
  explicit operator bool() const { return true; }
};
extern FakeSerial Serial;

// UART stub (src/vtx.cpp): nothing attached.
#define SERIAL_8N2 0
class HardwareSerial {
 public:
  explicit HardwareSerial(PinName) {}
  HardwareSerial(PinName, PinName) {}
  void begin(uint32_t, int = 0) {}
  void end() {}
  void enableHalfDuplexRx() {}
  int available() { return 0; }
  int read() { return -1; }
  size_t write(const uint8_t*, size_t n) { return n; }
  size_t write(uint8_t) { return 1; }
  void flush() {}
  int availableForWrite() { return 64; }
 protected:
  // Like the STM32 core: left uninitialised by the constructors (src/uart_port.h clears them)
  bool _written, _rx_invert, _tx_invert, _data_invert;
};

// ---- STM32 HAL bits used by src/pdb.cpp (GPIO writes are recorded)
struct GPIO_TypeDef { uint32_t odr = 0; };
extern GPIO_TypeDef g_gpioB, g_gpioC, g_gpioE;
#define GPIOB (&g_gpioB)
#define GPIOC (&g_gpioC)
#define GPIOE (&g_gpioE)
#define GPIO_PIN_0 0x0001
#define GPIO_PIN_1 0x0002
#define GPIO_PIN_2 0x0004
#define GPIO_PIN_4 0x0010
#define GPIO_PIN_5 0x0020
enum GPIO_PinState { GPIO_PIN_RESET = 0, GPIO_PIN_SET = 1 };
struct GPIO_InitTypeDef { uint32_t Pin, Mode, Pull, Speed, Alternate; };
#define GPIO_MODE_OUTPUT_PP 1
#define GPIO_NOPULL 0
#define GPIO_SPEED_FREQ_LOW 0
inline void HAL_GPIO_WritePin(GPIO_TypeDef* p, uint16_t pin, GPIO_PinState s) { if (s) p->odr |= pin; else p->odr &= ~pin; }
inline void HAL_GPIO_Init(GPIO_TypeDef*, GPIO_InitTypeDef*) {}
#define __HAL_RCC_GPIOB_CLK_ENABLE() do {} while (0)
#define __HAL_RCC_GPIOC_CLK_ENABLE() do {} while (0)
#define __HAL_RCC_GPIOE_CLK_ENABLE() do {} while (0)
#define SYSCFG_SWITCH_PC2 0
#define SYSCFG_SWITCH_PC2_CLOSE 0
inline void HAL_SYSCFG_AnalogSwitchConfig(uint32_t, uint32_t) {}

// GPIO (the sensor test's I2C bus recovery toggles pins)
#define INPUT 0
#define OUTPUT 1
#define INPUT_PULLUP 2
#define OUTPUT_OPEN_DRAIN 3
#define LOW 0
#define HIGH 1
inline void pinMode(uint32_t, uint32_t) {}
inline void digitalWrite(uint32_t, uint32_t) {}
inline int digitalRead(uint32_t) { return HIGH; }
inline void delayMicroseconds(uint32_t) {}
