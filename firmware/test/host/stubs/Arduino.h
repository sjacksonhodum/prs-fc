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

// STM32 pin names used by the board UART table
enum PinName { PA_2, PA_3, PA_9_ALT1, PA_10_ALT1, PB_10, PB_11, PE_7, PE_8 };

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
