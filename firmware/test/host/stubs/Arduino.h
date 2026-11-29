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
  using Print::write;
  void flush() {}
  int room = 127;                      // stm32duino default CDC queue (2 x 64 B) minus one
  int availableForWrite() { return room; }
  int available() { return 0; }
  int read() { return -1; }
  explicit operator bool() const { return true; }
};
extern FakeSerial Serial;
